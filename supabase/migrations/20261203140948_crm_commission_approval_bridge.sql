-- La déclaration et la décision sont indépendantes de l’attribution des réels.
alter table public.establishments
  add column prime_status text not null default 'historique',
  add column prime_declared_at timestamptz,
  add column prime_decided_at timestamptz,
  add constraint establishments_prime_status_check check (
    (prime_status = 'historique' and prime_declared_at is null and prime_decided_at is null)
    or (prime_status = 'a_valider' and prime_declared_at is not null and prime_decided_at is null)
    or (prime_status in ('validee','refusee') and prime_declared_at is not null
      and prime_decided_at is not null and prime_decided_at >= prime_declared_at)
  );

-- Les deux déclarations historiques entrent en revue sans toucher aux réels.
update public.establishments
set prime_status='a_valider',
  prime_declared_at=(client_triggered_at::timestamp at time zone 'Europe/Paris')
where client_triggered_by is not null and client_triggered_at is not null;

create index establishments_pending_prime_idx
  on public.establishments (prime_declared_at, id) where prime_status='a_valider';

-- Un objectif agence a son propre périmètre et ne rentre pas dans les totaux des objectifs commerciaux.
create table public.objectifs_financiers_agence (
  period_code text primary key check (period_code ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  objectif_ca numeric(14,2) not null check (objectif_ca >= 0),
  objectif_marge numeric(14,2) not null check (objectif_marge >= 0),
  updated_at timestamptz not null default now()
);
alter table public.objectifs_financiers_agence enable row level security;
revoke all on public.objectifs_financiers_agence from public, anon, authenticated;
grant select,insert,update on public.objectifs_financiers_agence to service_role;
create trigger update_agency_objective_updated_at before update on public.objectifs_financiers_agence
  for each row execute function public.update_updated_at_column();

create or replace function public.guard_crm_establishment_write()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if current_user = 'postgres' then return new; end if;

  if tg_op = 'INSERT' then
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
    if new.commercial_id is distinct from old.commercial_id and not public.is_active_admin()
      and not (old.commercial_id is null and coalesce(new.commercial_id=auth.uid(),false)) then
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
revoke all on function public.guard_crm_establishment_write() from public, anon, authenticated;

create or replace function public.convert_crm_establishment(
  p_establishment_id uuid, p_kind text, p_manual_evidence text default null
)
returns table (converted_at timestamptz, beneficiary_id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  direction boolean := public.is_active_admin();
  fiche public.establishments%rowtype;
  conversion_time timestamptz := statement_timestamp();
  historical boolean;
  month_start text := to_char((statement_timestamp() at time zone 'Europe/Paris') - interval '12 months', 'YYYY-MM');
  month_end text := to_char(statement_timestamp() at time zone 'Europe/Paris', 'YYYY-MM');
  evidence text := nullif(btrim(p_manual_evidence), '');
begin
  if caller is null or not exists(select 1 from public.profiles p where p.id=caller and p.actif) then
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
  if not exists(select 1 from public.profiles p where p.id=fiche.commercial_id and p.actif) then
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
      'needs_history_review',p_kind='apporte' and historical,
      'manual_evidence',case when p_kind='apporte' and historical then left(evidence,1000) end))
  where e.id=fiche.id;
  return query select conversion_time, null::uuid;
end;
$$;
revoke all on function public.convert_crm_establishment(uuid,text,text) from public, anon;
grant execute on function public.convert_crm_establishment(uuid,text,text) to authenticated;

-- Appelé exclusivement par le pont authentifié, après contrôle admin dans crm-pont.
create function public.review_crm_commission_client(
  p_establishment_id uuid, p_declared_at timestamptz, p_decision text,
  p_actor_id uuid, p_actor_name text, p_request_id uuid, p_manual_evidence text default null
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  fiche public.establishments%rowtype;
  declaration jsonb;
  decision_time timestamptz;
  evidence text := nullif(btrim(p_manual_evidence),'');
  month_start text;
  month_end text;
begin
  if current_setting('role', true) is distinct from 'service_role' or auth.uid() is not null then
    raise exception using errcode='42501', message='Décision réservée au pont agence.';
  end if;
  if p_decision is null or p_decision not in ('validee','refusee') or p_actor_id is null
      or p_request_id is null or nullif(btrim(p_actor_name),'') is null or p_declared_at is null then
    raise exception using errcode='22023', message='Décision ou auteur agence invalide.';
  end if;
  select e.* into fiche from public.establishments e where e.id=p_establishment_id for update;
  if not found or fiche.prime_declared_at is distinct from p_declared_at then
    raise exception using errcode='P0002', message='La déclaration a changé. Actualisez la liste.';
  end if;
  declaration := fiche.client_conversion_history->-1;
  if fiche.prime_status=p_decision and declaration->>'request_id'=p_request_id::text then
    return jsonb_build_object('primeStatus',fiche.prime_status,'decidedAt',fiche.prime_decided_at);
  end if;
  if fiche.prime_status <> 'a_valider' or fiche.client_triggered_by is null or fiche.client_triggered_at is null then
    raise exception using errcode='P0002', message='Cette déclaration n’est plus en attente.';
  end if;
  if p_decision='validee' and declaration->>'needs_history_review'='true' then
    if evidence is null or char_length(evidence)<15 then
      raise exception using errcode='22023', message='Consignez la vérification des douze mois dans l’App Agence.';
    end if;
    month_start := to_char((fiche.prime_declared_at at time zone 'Europe/Paris') - interval '12 months','YYYY-MM');
    month_end := to_char(fiche.prime_declared_at at time zone 'Europe/Paris','YYYY-MM');
    if exists(select 1 from public.performances_clients r where r.etablissement_id=fiche.id
        and r.period_code between month_start and month_end and r.statut_cloture='confirme' and r.chiffre_affaires<>0)
      or exists(select 1 from public.previsions_clients f where f.etablissement_id=fiche.id
        and f.period_code between month_start and month_end and f.chiffre_affaires_estime_planning<>0) then
      raise exception using errcode='22023', message='Du CA ou du planning figure dans les douze mois précédant la déclaration.';
    end if;
  end if;

  decision_time := clock_timestamp();
  update public.establishments e set prime_status=p_decision, prime_decided_at=decision_time,
    client_conversion_history=e.client_conversion_history || jsonb_build_array(jsonb_build_object(
      'at',decision_time,'kind','decision_prime','decision',p_decision,'agencyUserId',p_actor_id,
      'actor_name',left(btrim(p_actor_name),200),'request_id',p_request_id,'manual_evidence',left(evidence,1000)))
  where e.id=fiche.id;
  return jsonb_build_object('primeStatus',p_decision,'decidedAt',decision_time);
end;
$$;
revoke all on function public.review_crm_commission_client(uuid,timestamptz,text,uuid,text,uuid,text) from public, anon, authenticated;
grant execute on function public.review_crm_commission_client(uuid,timestamptz,text,uuid,text,uuid,text) to service_role;

-- Remplacement atomique des quatre objectifs du mois, sans migration des doublons historiques.
create function public.save_crm_action_objectives(
  p_user_id uuid, p_period_code text, p_visite integer, p_phoning integer, p_mailing integer, p_rdv integer
)
returns void language plpgsql security invoker set search_path = ''
as $$
begin
  if p_user_id is null or p_period_code is null or p_period_code!~'^[0-9]{4}-(0[1-9]|1[0-2])$'
    or p_visite is null or p_phoning is null or p_mailing is null or p_rdv is null
    or least(p_visite,p_phoning,p_mailing,p_rdv)<0 then
    raise exception using errcode='22023', message='Objectifs d’activité invalides.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text||':'||p_period_code,0));
  delete from public.objectifs_actions where user_id=p_user_id and period_code=p_period_code and period_type='mois'
    and action_type in ('visite','phoning','mailing','rdv');
  insert into public.objectifs_actions (user_id,period_code,period_type,action_type,objectif)
  select p_user_id,p_period_code,'mois',a.kind,a.amount
  from (values ('visite',p_visite),('phoning',p_phoning),('mailing',p_mailing),('rdv',p_rdv)) a(kind,amount);
end;
$$;
revoke all on function public.save_crm_action_objectives(uuid,text,integer,integer,integer,integer) from public, anon, authenticated;
grant execute on function public.save_crm_action_objectives(uuid,text,integer,integer,integer,integer) to service_role;

-- Les anciens brouillons réouverts sont détectés dans l’audit. Les écritures
-- d’audit restent réservées au trigger et au service.
alter function public.log_financial_change() security definer;
alter function public.log_financial_change() set search_path = 'pg_catalog', 'public';
revoke insert on public.financial_change_history from public, anon, authenticated;
revoke execute on function public.log_financial_change() from public, anon, authenticated;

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
    from public.establishments e where e.id=new.etablissement_id and e.prime_status='validee' for share;
  if beneficiary_id is null or approved_at is null or clock_timestamp()<approved_at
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
