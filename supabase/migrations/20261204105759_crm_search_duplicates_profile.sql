create extension if not exists unaccent with schema extensions;
create extension if not exists pg_trgm with schema extensions;

create function public.normalize_crm_search(p_value text)
returns text language sql stable security invoker set search_path = ''
as $$
  select btrim(regexp_replace(lower(extensions.unaccent(coalesce(p_value,''))), '[^a-z0-9]+',' ','g'));
$$;
revoke all on function public.normalize_crm_search(text) from public, anon;
grant execute on function public.normalize_crm_search(text) to authenticated, service_role;

-- Les deux écrans utilisent le même classement, sous les droits du demandeur.
create function public.search_crm_establishments(
  p_query text, p_linkable boolean default false, p_active boolean default true,
  p_status text default null, p_commercial_id uuid default null, p_outside_portfolio boolean default false,
  p_group text default null, p_sector text default null, p_activity text default null, p_city text default null
)
returns setof jsonb language sql stable security invoker set search_path = ''
as $$
  with query as (
    select public.normalize_crm_search(left(p_query,120)) as phrase
  ), candidates as materialized (
    select e.id,e.nom,e.adresse,e.code_postal,e.ville,e.siret,e.statut,e.erp_client_code,
      e.commercial_id,e.created_at,e.actif,e.is_agency,
      case when g.id is not null then jsonb_build_object('valeur',g.valeur) end as groupe,
      case when s.id is not null then jsonb_build_object('valeur',s.valeur) end as secteur,
      case when a.id is not null then jsonb_build_object('valeur',a.valeur) end as activite,
      public.normalize_crm_search(e.nom) as normalized_name,
      public.normalize_crm_search(e.erp_client_code) as normalized_erp_code,
      public.normalize_crm_search(e.siret) as normalized_siret,
      public.normalize_crm_search(concat_ws(' ',e.nom,e.ville,e.erp_client_code,e.siret)) as search_text,
      public.normalize_crm_search(regexp_replace(concat_ws(' ',e.nom,e.ville,e.erp_client_code,e.siret),
        '[-‐‑‒–—−''’ʼ]', '', 'g')) as joined_search_text
    from public.establishments e
    left join public.parametrages g on g.id=e.groupe_id
    left join public.parametrages s on s.id=e.secteur_id
    left join public.parametrages a on a.id=e.activite_id
    where e.actif=p_active and (not p_linkable or e.agency_client_id is null)
      and (p_status is null or e.statut::text=p_status)
      and (p_commercial_id is null or case when p_outside_portfolio then e.commercial_id is distinct from p_commercial_id
        else e.commercial_id=p_commercial_id end)
      and (p_group is null or g.valeur=p_group)
      and (p_sector is null or s.valeur=p_sector)
      and (p_activity is null or a.valeur=p_activity)
      and (p_city is null or e.ville=p_city)
  )
  select to_jsonb(c)-array['normalized_name','normalized_erp_code','normalized_siret','search_text','joined_search_text']
  from candidates c cross join query q
  where q.phrase <> '' and not exists (
    select 1 from unnest(string_to_array(q.phrase,' ')) as words(word)
    where strpos(c.search_text,word)=0 and strpos(c.joined_search_text,word)=0
  )
  order by case
    when q.phrase in (c.normalized_erp_code,c.normalized_siret) then 0
    when q.phrase=c.normalized_name then 1
    when starts_with(c.normalized_name,q.phrase) then 2
    when strpos(c.normalized_name,q.phrase)>0 then 3
    when not exists (select 1 from unnest(string_to_array(q.phrase,' ')) as words(word)
        where strpos(c.normalized_name,word)=0) then 4
    else 5
  end, c.normalized_name,c.id
  limit 30;
$$;
revoke all on function public.search_crm_establishments(text,boolean,boolean,text,uuid,boolean,text,text,text,text) from public, anon;
grant execute on function public.search_crm_establishments(text,boolean,boolean,text,uuid,boolean,text,text,text,text) to authenticated, service_role;

create function public.list_crm_duplicate_groups()
returns jsonb language sql stable security invoker set search_path = ''
as $$
  with recursive candidates as materialized (
    select e.id,e.nom,e.statut,e.commercial_id,e.is_agency,e.agency_client_id,e.erp_client_code,e.siret,e.ville,
      public.normalize_crm_search(e.nom) as name_key,
      nullif(regexp_replace(coalesce(e.siret,''),'[^0-9]','','g'),'') as siret_key,
      nullif(lower(btrim(e.erp_client_code)),'') as erp_key
    from public.establishments e where e.actif
  ), pairs as materialized (
    select a.id as left_id,b.id as right_id
    from candidates a join candidates b on a.id<b.id
    where (a.siret_key is not null and a.siret_key=b.siret_key)
      or (a.erp_key is not null and a.erp_key=b.erp_key)
      or (a.name_key<>'' and a.name_key=b.name_key)
      or (length(a.name_key)>=10 and length(b.name_key)>=10
        and abs(length(a.name_key)-length(b.name_key))<=5
        and extensions.similarity(a.name_key,b.name_key)>=0.84)
  ), edges as (
    select left_id as id,right_id as neighbor from pairs
    union all
    select right_id,left_id from pairs
  ), reachable(member,root) as (
    select distinct id,id from edges
    union
    select e.neighbor,r.root from reachable r join edges e on e.id=r.member
  ), members as materialized (
    select member,min(root::text) as group_id from reachable group by member
  ), action_totals as (
    select a.etablissement_id,count(*) as amount from public.actions a join members m on m.member=a.etablissement_id group by 1
  ), contact_totals as (
    select c.etablissement_id,count(*) as amount from public.contacts c join members m on m.member=c.etablissement_id group by 1
  ), actual_totals as (
    select p.etablissement_id,count(*) as amount,count(*) filter(where p.source='agence') as erp_amount
    from public.performances_clients p join members m on m.member=p.etablissement_id group by 1
  ), groups as (
    select m.group_id,jsonb_agg(jsonb_build_object(
      'id',c.id,'nom',c.nom,'ville',c.ville,'statut',c.statut,'commercial_id',c.commercial_id,
      'commercial_nom',case when c.is_agency then 'Agence' when p.id is not null then concat_ws(' ',p.prenom,p.nom) end,
      'is_agency',c.is_agency,'agency_client_id',c.agency_client_id,'erp_client_code',c.erp_client_code,'siret',c.siret,
      'actions_count',coalesce(a.amount,0),'contacts_count',coalesce(co.amount,0),
      'actuals_count',coalesce(r.amount,0),'erp_actuals_count',coalesce(r.erp_amount,0)
    ) order by c.name_key,c.id) as clients
    from members m join candidates c on c.id=m.member
    left join public.profiles p on p.id=c.commercial_id
    left join action_totals a on a.etablissement_id=c.id
    left join contact_totals co on co.etablissement_id=c.id
    left join actual_totals r on r.etablissement_id=c.id
    group by m.group_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('groupId',group_id,'clients',clients)
    order by clients->0->>'nom',group_id),'[]'::jsonb) from groups;
$$;
revoke all on function public.list_crm_duplicate_groups() from public, anon, authenticated;
grant execute on function public.list_crm_duplicate_groups() to service_role;

create or replace function public.crm_establishment_bridge_actor(p_operation text default null)
returns public.agency_bridge_journal
language sql stable security definer set search_path = ''
as $$
  select j.* from public.agency_bridge_journal j
  where current_setting('role', true)='service_role' and auth.uid() is null
    and j.request_id=nullif(current_setting('crm.establishment_bridge_request',true),'')::uuid
    and j.direction='agence_vers_crm' and j.status='processing'
    and j.operation in ('create_crm_establishment_from_agency','set_crm_commercial','update_crm_erp_code',
      'update_crm_establishment_profile','merge_crm_establishments')
    and (p_operation is null or j.operation=p_operation)
    and j.actor_agency_user_id is not null and nullif(btrim(j.actor_name),'') is not null;
$$;

create or replace function public.crm_manage_linked_establishment(
  p_request_id uuid, p_operation text, p_payload jsonb
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  bridge_actor public.agency_bridge_journal;
  fiche public.establishments%rowtype;
  updated_client jsonb;
  agency_id text := nullif(btrim(p_payload->>'agencyClientId'),'');
  erp_code text := nullif(btrim(p_payload->>'erpClientCode'),'');
  owner_id uuid;
  activity_id uuid;
  sector_id uuid;
  group_id uuid;
  agency_portfolio boolean;
  status text := coalesce(nullif(btrim(p_payload->>'statut'),''),'prospect');
  company_name text := nullif(btrim(p_payload->>'nom'),'');
  kind text := p_payload->>'conversionKind';
  siret_value text := nullif(btrim(p_payload->>'siret'),'');
begin
  if current_setting('role',true) is distinct from 'service_role' or auth.uid() is not null
    or p_operation is null or p_operation not in
      ('update_crm_erp_code','create_crm_establishment_from_agency','set_crm_commercial','update_crm_establishment_profile') then
    raise exception using errcode='42501', message='Mutation réservée au pont agence.';
  end if;
  perform set_config('crm.establishment_bridge_request',p_request_id::text,true);
  bridge_actor := public.crm_establishment_bridge_actor(p_operation);
  if bridge_actor.id is null then
    raise exception using errcode='42501', message='Auteur agence authentifié obligatoire.';
  end if;

  if p_operation <> 'create_crm_establishment_from_agency' then
    select * into fiche from public.establishments
    where id=(p_payload->>'establishmentId')::uuid and nullif(btrim(agency_client_id),'') is not null
      and (agency_id is null or agency_client_id=agency_id) for update;
    if not found then
      raise exception using errcode='P0002', message='Fiche CRM reliée introuvable.';
    end if;
  end if;

  if p_operation in ('update_crm_erp_code','create_crm_establishment_from_agency') and erp_code is null then
    raise exception using errcode='22023', message='Matricule ERP obligatoire.';
  end if;
  if p_operation in ('create_crm_establishment_from_agency','update_crm_establishment_profile') then
    activity_id := case when p_payload ? 'activityId' then nullif(btrim(p_payload->>'activityId'),'')::uuid else fiche.activite_id end;
    sector_id := case when p_payload ? 'sectorId' then nullif(btrim(p_payload->>'sectorId'),'')::uuid else fiche.secteur_id end;
    group_id := case when p_payload ? 'groupId' then nullif(btrim(p_payload->>'groupId'),'')::uuid else fiche.groupe_id end;
    if not exists(select 1 from public.parametrages where id=activity_id and categorie='activite')
      or not exists(select 1 from public.parametrages where id=sector_id and categorie='secteur')
      or (group_id is not null and not exists(select 1 from public.parametrages where id=group_id and categorie='groupe')) then
      raise exception using errcode='22023', message='Activité et secteur obligatoires. Choisissez des valeurs du référentiel CRM.';
    end if;
  end if;
  if p_operation in ('create_crm_establishment_from_agency','set_crm_commercial') then
    if p_payload ? 'isAgency' and jsonb_typeof(p_payload->'isAgency') <> 'boolean' then
      raise exception using errcode='22023', message='Indicateur Agence invalide.';
    end if;
    agency_portfolio := coalesce((p_payload->>'isAgency')::boolean,false);
    owner_id := nullif(btrim(p_payload->>'commercialId'),'')::uuid;
    if (agency_portfolio and owner_id is not null)
      or (not agency_portfolio and (owner_id is null or not exists(
        select 1 from public.profiles p where p.id=owner_id and p.actif
      ))) then
      raise exception using errcode='22023', message='Choisissez un commercial actif ou Agence.';
    end if;
  end if;

  if p_operation='update_crm_erp_code' then
    update public.establishments set erp_client_code=erp_code where id=fiche.id returning * into fiche;
  elsif p_operation='update_crm_establishment_profile' then
    update public.establishments set activite_id=activity_id,secteur_id=sector_id,groupe_id=group_id
      where id=fiche.id returning * into fiche;
  elsif p_operation='set_crm_commercial' then
    update public.establishments set commercial_id=owner_id,is_agency=agency_portfolio
      where id=fiche.id returning * into fiche;
  else
    if agency_id is null or company_name is null or status not in ('prospect','client','ancien_client')
      or (siret_value is not null and siret_value !~ '^[0-9]{14}$')
      or (status='client' and (kind is null or kind not in ('historique','apporte')
        or (agency_portfolio and kind='apporte'))) then
      raise exception using errcode='22023', message='Identité, statut ou type de conversion invalide.';
    end if;
    if exists(select 1 from public.establishments e where e.agency_client_id=agency_id) then
      raise exception using errcode='23505', message='Ce client agence est déjà relié.';
    end if;
    insert into public.establishments (nom,adresse,code_postal,ville,siret,statut,commercial_id,is_agency,agency_client_id,erp_client_code,activite_id,secteur_id,groupe_id)
      values (company_name,nullif(btrim(p_payload->>'adresse'),''),nullif(btrim(p_payload->>'codePostal'),''),
        nullif(btrim(p_payload->>'ville'),''),siret_value,
        (case when status='ancien_client' then 'ancien_client' else 'prospect' end)::public.establishment_status,
        owner_id,agency_portfolio,agency_id,erp_code,activity_id,sector_id,group_id)
      returning * into fiche;
    if status='client' then
      perform public.convert_crm_establishment(fiche.id,kind,nullif(btrim(p_payload->>'manualEvidence'),''));
      select * into strict fiche from public.establishments where id=fiche.id;
    end if;
  end if;
  perform set_config('crm.establishment_bridge_request','',true);
  updated_client := jsonb_build_object('id',fiche.id,'nom',fiche.nom,'statut',fiche.statut,'erp_client_code',fiche.erp_client_code,
    'agency_client_id',fiche.agency_client_id,'commercial_id',fiche.commercial_id,'is_agency',fiche.is_agency,
    'prime_status',fiche.prime_status,'activite_id',fiche.activite_id,'secteur_id',fiche.secteur_id,'groupe_id',fiche.groupe_id);
  update public.agency_bridge_journal set status='success',response_status=200,
    response_body=jsonb_build_object('client',updated_client),completed_at=clock_timestamp()
    where id=bridge_actor.id;
  return updated_client;
end;
$$;

-- Les événements d'attribution, de conversion et l'audit des réels restent sur
-- leur fiche d'origine. Le journal de fusion relie les deux fiches.
create function public.merge_crm_establishments(
  p_request_id uuid, p_keep_id uuid, p_absorb_id uuid, p_confirmed boolean
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  bridge_actor public.agency_bridge_journal;
  kept public.establishments%rowtype;
  absorbed public.establishments%rowtype;
  moved_actions integer;
  moved_contacts integer;
  moved_forecasts integer;
  moved_history integer;
  moved_forecast_history integer;
  moved_link boolean;
  result jsonb;
begin
  if current_setting('role',true) is distinct from 'service_role' or auth.uid() is not null then
    raise exception using errcode='42501',message='Fusion réservée au pont agence.';
  end if;
  perform set_config('crm.establishment_bridge_request',p_request_id::text,true);
  bridge_actor := public.crm_establishment_bridge_actor('merge_crm_establishments');
  if bridge_actor.id is null then
    raise exception using errcode='42501',message='Auteur agence authentifié obligatoire.';
  end if;
  if p_confirmed is not true or p_keep_id is null or p_absorb_id is null or p_keep_id=p_absorb_id then
    raise exception using errcode='22023',message='Confirmez la fusion de deux fiches distinctes.';
  end if;

  perform e.id from public.establishments e where e.id in (p_keep_id,p_absorb_id) order by e.id for update;
  select * into kept from public.establishments where id=p_keep_id and actif;
  select * into absorbed from public.establishments where id=p_absorb_id and actif;
  if kept.id is null or absorbed.id is null then
    raise exception using errcode='P0002',message='Deux fiches CRM actives sont nécessaires.';
  end if;
  if nullif(btrim(kept.agency_client_id),'') is not null and nullif(btrim(absorbed.agency_client_id),'') is not null
      and kept.agency_client_id<>absorbed.agency_client_id then
    raise exception using errcode='P0004',message='Les deux fiches sont liées à des clients agence différents.';
  end if;
  if absorbed.prime_status<>'historique' or absorbed.client_triggered_by is not null or exists (
    select 1 from public.performances_clients r where r.etablissement_id=absorbed.id
    and (r.source='agence' or r.agency_client_id is not null or r.prime_beneficiaire_id is not null or coalesce(r.prime_montant,0)<>0)
  ) or exists (
    select 1 from public.financial_change_history h where h.etablissement_id=absorbed.id
      and h.record_type='performance_client' and exists (
        select 1 from (values (h.before_data),(h.after_data)) as revisions(data)
        where data->>'source'='agence' or data->>'agency_client_id' is not null
          or data->>'prime_beneficiaire_id' is not null or coalesce((data->>'prime_montant')::numeric,0)<>0
      )
  ) then
    raise exception using errcode='P0004',message='La fiche absorbée possède des réels ERP ou un dossier de prime.';
  end if;
  if exists (
    select 1 from public.previsions_clients s join public.previsions_clients t on t.period_code=s.period_code
    where s.etablissement_id=absorbed.id and t.etablissement_id=kept.id
  ) then
    raise exception using errcode='P0004',message='Les deux fiches ont une prévision sur le même mois.';
  end if;
  moved_link := nullif(btrim(kept.agency_client_id),'') is null and nullif(btrim(absorbed.agency_client_id),'') is not null;
  if moved_link and nullif(btrim(kept.erp_client_code),'') is not null
    and nullif(btrim(absorbed.erp_client_code),'') is not null
    and lower(btrim(kept.erp_client_code))<>lower(btrim(absorbed.erp_client_code)) then
    raise exception using errcode='P0004',message='Les matricules ERP doivent être harmonisés avant de transférer la liaison.';
  end if;

  if moved_link and exists (
    select 1 from public.performances_clients r where r.etablissement_id=kept.id
      and r.agency_client_id is not null and r.agency_client_id<>absorbed.agency_client_id
  ) then
    raise exception using errcode='P0004',message='Le transfert de liaison contredit les réels ERP de la fiche conservée.';
  end if;

  update public.actions set etablissement_id=kept.id where etablissement_id=absorbed.id;
  get diagnostics moved_actions=row_count;
  update public.contacts set etablissement_id=kept.id where etablissement_id=absorbed.id;
  get diagnostics moved_contacts=row_count;
  update public.previsions_clients set etablissement_id=kept.id where etablissement_id=absorbed.id;
  get diagnostics moved_forecasts=row_count;
  update public.competitors_history set etablissement_id=kept.id where etablissement_id=absorbed.id;
  get diagnostics moved_history=row_count;
  update public.financial_change_history set etablissement_id=kept.id
    where etablissement_id=absorbed.id and record_type='prevision_client';
  get diagnostics moved_forecast_history=row_count;
  if moved_link then
    update public.establishments set actif=false,agency_client_id=null,erp_client_code=null where id=absorbed.id;
    update public.establishments set agency_client_id=absorbed.agency_client_id,
      erp_client_code=coalesce(nullif(btrim(kept.erp_client_code),''),absorbed.erp_client_code) where id=kept.id;
  else
    update public.establishments set actif=false where id=absorbed.id;
  end if;

  result := jsonb_build_object('keptId',kept.id,'absorbedId',absorbed.id,'archived',true,
    'agencyLinkTransferred',moved_link,'actionsMoved',moved_actions,'contactsMoved',moved_contacts,
    'forecastsMoved',moved_forecasts,'historyMoved',moved_history,'forecastHistoryMoved',moved_forecast_history);
  update public.agency_bridge_journal set status='success',response_status=200,
    response_body=result || jsonb_build_object('previousAgencyClientId',absorbed.agency_client_id,
      'previousErpClientCode',absorbed.erp_client_code),completed_at=clock_timestamp()
    where id=bridge_actor.id;
  perform set_config('crm.establishment_bridge_request','',true);
  return result || jsonb_build_object('previousAgencyClientId',absorbed.agency_client_id,
    'previousErpClientCode',absorbed.erp_client_code);
end;
$$;
revoke all on function public.merge_crm_establishments(uuid,uuid,uuid,boolean) from public, anon, authenticated;
grant execute on function public.merge_crm_establishments(uuid,uuid,uuid,boolean) to service_role;
