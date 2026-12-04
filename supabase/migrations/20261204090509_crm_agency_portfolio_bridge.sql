-- Un client Agence est distinct d'une fiche en attente d'attribution.
alter table public.establishments
  add column is_agency boolean not null default false,
  add constraint establishments_agency_portfolio_check check (
    not is_agency or (commercial_id is null and client_triggered_by is null and prime_status='historique')
  );
alter table public.previsions_clients alter column user_id drop not null;
alter table public.performances_clients alter column user_id drop not null,
  add constraint performances_clients_agency_scope_check check (
    user_id is not null or (source='agence' and agency_client_id is not null)
  );

alter table public.establishment_assignment_history
  add column previous_is_agency boolean not null default false,
  add column new_is_agency boolean not null default false,
  add column actor_agency_user_id uuid,
  add column actor_name text,
  add constraint establishment_assignment_history_actor_check check (
    (actor_agency_user_id is null and actor_name is null)
    or (changed_by is null and actor_agency_user_id is not null and nullif(btrim(actor_name),'') is not null)
  );

-- Le contexte est transactionnel et lié à une requête authentifiée par le pont.
create function public.crm_establishment_bridge_actor(p_operation text default null)
returns public.agency_bridge_journal
language sql stable security definer set search_path = ''
as $$
  select j.* from public.agency_bridge_journal j
  where current_setting('role', true)='service_role' and auth.uid() is null
    and j.request_id=nullif(current_setting('crm.establishment_bridge_request',true),'')::uuid
    and j.direction='agence_vers_crm' and j.status='processing'
    and j.operation in ('create_crm_establishment_from_agency','set_crm_commercial','update_crm_erp_code')
    and (p_operation is null or j.operation=p_operation)
    and j.actor_agency_user_id is not null and nullif(btrim(j.actor_name),'') is not null;
$$;
revoke all on function public.crm_establishment_bridge_actor(text) from public, anon, authenticated, service_role;


create or replace function public.guard_crm_establishment_write()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if current_user = 'postgres' then return new; end if;

  if tg_op = 'INSERT' then
    if new.is_agency and not public.is_active_admin() then
      raise exception using errcode='42501', message='La direction gère le portefeuille Agence.';
    end if;
    if new.statut = 'client' or new.client_triggered_by is not null
      or new.client_triggered_at is not null or new.converted_by is not null
      or new.client_conversion_history <> '[]'::jsonb
      or new.prime_status <> 'historique' or new.prime_declared_at is not null or new.prime_decided_at is not null then
      raise exception using errcode = '42501', message = 'Créez la fiche avant de valider sa conversion.';
    end if;
    if new.agency_client_id is not null or new.erp_client_code is not null then
      raise exception using errcode = '42501', message = 'Utilisez le rapprochement agence.';
    end if;
  else
    if (new.client_triggered_by,new.client_triggered_at,new.converted_by,new.client_conversion_history)
        is distinct from (old.client_triggered_by,old.client_triggered_at,old.converted_by,old.client_conversion_history)
      or (new.prime_status,new.prime_declared_at,new.prime_decided_at)
        is distinct from (old.prime_status,old.prime_declared_at,old.prime_decided_at)
      or (new.statut = 'client' and old.statut <> 'client')
      or (old.statut in ('client','ancien_client') and new.statut = 'prospect') then
      raise exception using errcode = '42501', message = 'Utilisez la validation de conversion.';
    end if;
    if (new.commercial_id,new.is_agency) is distinct from (old.commercial_id,old.is_agency)
      and not public.is_active_admin()
      and not (not old.is_agency and not new.is_agency and old.commercial_id is null
        and coalesce(new.commercial_id=auth.uid(),false)) then
      raise exception using errcode = '42501', message = 'La direction gère les attributions commerciales.';
    end if;
    if current_user <> 'service_role' and (new.agency_client_id,new.erp_client_code)
        is distinct from (old.agency_client_id,old.erp_client_code) then
      raise exception using errcode = '42501', message = 'Utilisez le rapprochement agence.';
    end if;
  end if;
  return new;
end;
$$;


-- La mise en portefeuille Agence clôt la déclaration courante et laisse son
-- audit ainsi que tous les snapshots de primes déjà confirmées accessibles.
create function public.clear_crm_agency_commission()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  bridge_actor public.agency_bridge_journal := public.crm_establishment_bridge_actor('set_crm_commercial');
begin
  if old.prime_status <> 'historique' or old.client_triggered_by is not null then
    new.client_conversion_history := old.client_conversion_history || jsonb_build_array(jsonb_build_object(
      'at',statement_timestamp(),'kind','decision_prime','decision','refusee','reason','portefeuille_agence',
      'by',auth.uid(),'agencyUserId',bridge_actor.actor_agency_user_id,'actor_name',bridge_actor.actor_name,
      'request_id',bridge_actor.request_id,'previous_status',old.prime_status,
      'previous_beneficiary',old.client_triggered_by,'previous_triggered_at',old.client_triggered_at,
      'previous_declared_at',old.prime_declared_at,'previous_decided_at',old.prime_decided_at));
  end if;
  new.client_triggered_by := null;
  new.prime_status := 'historique';
  new.prime_declared_at := null;
  new.prime_decided_at := null;
  return new;
end;
$$;
revoke all on function public.clear_crm_agency_commission() from public, anon, authenticated;
-- Triggers BEFORE : le contrôle des droits précède l'effacement des champs.
create trigger zz_clear_crm_agency_commission before update of is_agency on public.establishments
  for each row when (new.is_agency and not old.is_agency)
  execute function public.clear_crm_agency_commission();

create or replace function public.log_establishment_assignment()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  bridge_actor public.agency_bridge_journal;
  previous_id uuid := case when tg_op='INSERT' then null else old.commercial_id end;
  previous_agency boolean := case when tg_op='INSERT' then false else old.is_agency end;
begin
  if (new.commercial_id,new.is_agency) is not distinct from (previous_id,previous_agency) then
    return new;
  end if;
  if caller is null then
    bridge_actor := public.crm_establishment_bridge_actor();
    if bridge_actor.id is null or bridge_actor.operation='update_crm_erp_code' then
      raise exception using errcode='42501', message='Auteur CRM ou agence authentifié obligatoire.';
    end if;
  end if;
  insert into public.establishment_assignment_history (
    etablissement_id,previous_commercial_id,new_commercial_id,changed_by,
    previous_is_agency,new_is_agency,actor_agency_user_id,actor_name
  ) values (
    new.id,previous_id,new.commercial_id,caller,previous_agency,new.is_agency,
    bridge_actor.actor_agency_user_id,bridge_actor.actor_name
  );
  return new;
end;
$$;
drop trigger log_establishment_assignment_change on public.establishments;
create trigger log_establishment_assignment_change
  after insert or update of commercial_id,is_agency on public.establishments
  for each row execute function public.log_establishment_assignment();

-- Trois mutations du pont, avec les mêmes contrôles et la même transaction.
create function public.crm_manage_linked_establishment(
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
  agency_portfolio boolean;
  status text := coalesce(nullif(btrim(p_payload->>'statut'),''),'prospect');
  company_name text := nullif(btrim(p_payload->>'nom'),'');
  kind text := p_payload->>'conversionKind';
  siret_value text := nullif(btrim(p_payload->>'siret'),'');
begin
  if current_setting('role',true) is distinct from 'service_role' or auth.uid() is not null
    or p_operation is null or p_operation not in
      ('update_crm_erp_code','create_crm_establishment_from_agency','set_crm_commercial') then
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
  if p_operation <> 'update_crm_erp_code' then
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
    insert into public.establishments (nom,adresse,code_postal,ville,siret,statut,commercial_id,is_agency,agency_client_id,erp_client_code)
      values (company_name,nullif(btrim(p_payload->>'adresse'),''),nullif(btrim(p_payload->>'codePostal'),''),
        nullif(btrim(p_payload->>'ville'),''),siret_value,
        (case when status='ancien_client' then 'ancien_client' else 'prospect' end)::public.establishment_status,
        owner_id,agency_portfolio,agency_id,erp_code)
      returning * into fiche;
    if status='client' then
      perform public.convert_crm_establishment(fiche.id,kind,nullif(btrim(p_payload->>'manualEvidence'),''));
      select * into strict fiche from public.establishments where id=fiche.id;
    end if;
  end if;
  perform set_config('crm.establishment_bridge_request','',true);
  updated_client := jsonb_build_object('id',fiche.id,'nom',fiche.nom,'statut',fiche.statut,'erp_client_code',fiche.erp_client_code,
    'agency_client_id',fiche.agency_client_id,'commercial_id',fiche.commercial_id,'is_agency',fiche.is_agency,
    'prime_status',fiche.prime_status);
  update public.agency_bridge_journal set status='success',response_status=200,
    response_body=jsonb_build_object('client',updated_client),completed_at=clock_timestamp()
    where id=bridge_actor.id;
  return updated_client;
end;
$$;
revoke all on function public.crm_manage_linked_establishment(uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.crm_manage_linked_establishment(uuid,text,jsonb) to service_role;


create or replace function public.convert_crm_establishment(
  p_establishment_id uuid, p_kind text, p_manual_evidence text default null
)
returns table (converted_at timestamptz, beneficiary_id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  bridge_actor public.agency_bridge_journal := public.crm_establishment_bridge_actor('create_crm_establishment_from_agency');
  direction boolean := public.is_active_admin() or bridge_actor.id is not null;
  fiche public.establishments%rowtype;
  conversion_time timestamptz := statement_timestamp();
  historical boolean;
  month_start text := to_char((statement_timestamp() at time zone 'Europe/Paris') - interval '12 months', 'YYYY-MM');
  month_end text := to_char(statement_timestamp() at time zone 'Europe/Paris', 'YYYY-MM');
  evidence text := nullif(btrim(p_manual_evidence), '');
begin
  if bridge_actor.id is null and (caller is null or not exists(select 1 from public.profiles p where p.id=caller and p.actif)) then
    raise exception using errcode = '42501', message = 'Compte CRM inactif.';
  end if;
  if p_kind is null or p_kind not in ('historique','apporte') then
    raise exception 'Choisissez client historique ou apporté.';
  end if;
  select e.* into fiche from public.establishments e where e.id=p_establishment_id for update;
  if not found or (not direction and fiche.commercial_id is distinct from caller) then
    raise exception using errcode = '42501', message = 'Fiche non accessible.';
  end if;
  if fiche.statut = 'client' then raise exception 'Cette fiche est déjà cliente.'; end if;
  if fiche.is_agency and p_kind='apporte' then
    raise exception using errcode='22023', message='Un client Agence est converti en client historique.';
  end if;
  if not fiche.is_agency and not exists(select 1 from public.profiles p where p.id=fiche.commercial_id and p.actif) then
    raise exception 'Attribuez d’abord un responsable commercial actif.';
  end if;

  historical := fiche.statut = 'ancien_client' or fiche.client_triggered_at is not null
    or fiche.agency_client_id is not null or jsonb_array_length(fiche.client_conversion_history) > 0
    or exists(select 1 from public.performances_clients r where r.etablissement_id=fiche.id and r.statut_cloture='confirme')
    or exists(select 1 from public.previsions_clients f where f.etablissement_id=fiche.id
      and (f.planning_synced_at is not null or f.chiffre_affaires_estime_planning <> 0));
  if p_kind = 'apporte' then
    if historical then
      if exists(select 1 from public.performances_clients r where r.etablissement_id=fiche.id
        and r.period_code between month_start and month_end and r.statut_cloture='confirme' and r.chiffre_affaires <> 0)
        or exists(select 1 from public.previsions_clients f where f.etablissement_id=fiche.id
          and f.period_code between month_start and month_end and f.chiffre_affaires_estime_planning <> 0) then
        raise exception 'Un CA ou une estimation issue du planning figure dans les douze derniers mois.';
      end if;
      if evidence is null or char_length(evidence) < 15 then
        raise exception 'Vérifiez les douze mois dans l’App Agence et consignez la source de la validation manuelle.';
      end if;
    end if;
  end if;

  update public.establishments e set statut='client', actif=true, converted_by=caller,
    client_triggered_by=case when p_kind='apporte' then fiche.commercial_id end,
    client_triggered_at=case when p_kind='apporte' then (conversion_time at time zone 'Europe/Paris')::date
      else coalesce(fiche.client_triggered_at,(conversion_time at time zone 'Europe/Paris')::date) end,
    prime_status=case when p_kind='apporte' then 'a_valider' else 'historique' end,
    prime_declared_at=case when p_kind='apporte' then conversion_time end,
    prime_decided_at=null,
    client_conversion_history=e.client_conversion_history || jsonb_build_array(jsonb_build_object(
      'at',conversion_time,'by',caller,'kind',p_kind,'commercial_id',fiche.commercial_id,
      'is_agency',fiche.is_agency,'agencyUserId',bridge_actor.actor_agency_user_id,
      'actor_name',bridge_actor.actor_name,'request_id',bridge_actor.request_id,
      'needs_history_review',p_kind='apporte' and historical,
      'manual_evidence',case when p_kind='apporte' and historical then left(evidence,1000) end))
  where e.id=fiche.id;
  return query select conversion_time, null::uuid;
end;
$$;

create or replace function public.freeze_performance_commission_v1()
returns trigger language plpgsql security definer set search_path = 'pg_catalog', 'public'
as $$
declare
  beneficiary_id uuid;
  triggered_at timestamptz;
  approved_at timestamptz;
  applied_rate numeric;
begin
  -- Le snapshot est figé dès la première clôture, y compris si le mois est rouvert.
  if tg_op='UPDATE' and (old.statut_cloture='confirme' or old.prime_montant is not null) then
    new.prime_beneficiaire_id := old.prime_beneficiaire_id;
    new.prime_taux := old.prime_taux;
    new.prime_montant := old.prime_montant;
    return new;
  end if;
  if new.statut_cloture<>'confirme' then
    new.prime_beneficiaire_id := null;
    new.prime_taux := null;
    new.prime_montant := null;
    return new;
  end if;

  if (tg_op='INSERT' and new.source='agence' and current_setting('role', true)='service_role'
        and auth.uid() is null and new.prime_taux=0 and new.prime_montant=0)
    or (tg_op='UPDATE' and exists(
      select 1 from public.financial_change_history h where h.record_type='performance_client'
        and h.etablissement_id=new.etablissement_id and h.period_code=new.period_code and h.record_id=new.id
        and (h.before_data->>'statut_cloture'='confirme' or h.after_data->>'statut_cloture'='confirme')
    )) then
    new.prime_beneficiaire_id := null;
    new.prime_taux := 0;
    new.prime_montant := 0;
    return new;
  end if;

  select e.client_triggered_by,e.client_triggered_at,e.prime_decided_at into beneficiary_id,triggered_at,approved_at
    from public.establishments e where e.id=new.etablissement_id and e.prime_status='validee' and not e.is_agency for share;
  if new.user_id is null or beneficiary_id is null or approved_at is null or clock_timestamp()<approved_at
    or new.period_code<to_char(approved_at at time zone 'Europe/Paris','YYYY-MM')
    or (new.source='agence' and new.cloture_at is null)
    or coalesce(new.cloture_at,statement_timestamp())<=approved_at then
    new.prime_beneficiaire_id := null;
    new.prime_taux := 0;
    new.prime_montant := 0;
    return new;
  end if;

  applied_rate := public.commission_rate_v1(new.period_code,triggered_at);
  new.prime_beneficiaire_id := beneficiary_id;
  new.prime_taux := applied_rate;
  new.prime_montant := round(greatest(new.marge,0)*applied_rate,2);
  return new;
end;
$$;
