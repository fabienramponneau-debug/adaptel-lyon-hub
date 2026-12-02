-- Aucun changement sur les lignes et les primes existantes.
alter table public.establishments
  add column client_conversion_history jsonb not null default '[]'::jsonb;
revoke truncate on public.establishments, public.contacts, public.competitors_history,
  public.establishment_assignment_history, public.performances_clients, public.profiles
  from public, anon, authenticated;

-- Seul le parcours administratif approuvé active et attribue le profil.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.profiles(id, nom, prenom, role, actif)
  values (new.id, coalesce(new.raw_user_meta_data->>'nom', 'Nom'),
    coalesce(new.raw_user_meta_data->>'prenom', 'Prénom'), 'commercial', false);
  return new;
end;
$$;

drop policy "Authenticated users can insert establishments" on public.establishments;
drop policy "Authenticated users can update establishments" on public.establishments;
drop policy "Authenticated users can delete establishments" on public.establishments;
drop policy "Authenticated users can view all establishments" on public.establishments;

create policy "Actifs consultent les établissements"
  on public.establishments for select to authenticated
  using (exists(select 1 from public.profiles where id=(select auth.uid()) and actif));

create policy "Actifs créent leurs établissements"
  on public.establishments for insert to authenticated
  with check ((select public.is_active_admin()) or (
    commercial_id = (select auth.uid()) and exists (
      select 1 from public.profiles where id = (select auth.uid()) and actif)));
create policy "Actifs modifient leurs établissements"
  on public.establishments for update to authenticated
  using ((select public.is_active_admin()) or (
    (commercial_id is null or commercial_id = (select auth.uid())) and exists (
      select 1 from public.profiles where id = (select auth.uid()) and actif)))
  with check ((select public.is_active_admin()) or commercial_id is null or commercial_id = (select auth.uid()));
create policy "Suppression direction ou prospect simple du portefeuille"
  on public.establishments for delete to authenticated
  using ((select public.is_active_admin()) or (
    commercial_id = (select auth.uid())
    and exists(select 1 from public.profiles where id=(select auth.uid()) and actif)
    and statut='prospect' and agency_client_id is null and erp_client_code is null
    and client_triggered_at is null and client_triggered_by is null and converted_by is null
    and client_conversion_history='[]'::jsonb
    and not exists(select 1 from public.performances_clients r where r.etablissement_id=establishments.id)
    and not exists(select 1 from public.previsions_clients f where f.etablissement_id=establishments.id)
  ));

create or replace function public.crm_can_edit_establishment(p_id uuid)
returns boolean language sql stable security invoker set search_path = ''
as $$
  select (select public.is_active_admin()) or exists (
    select 1 from public.establishments e join public.profiles p on p.id=(select auth.uid())
    where e.id=p_id and (e.commercial_id is null or e.commercial_id=p.id) and p.actif
  );
$$;
revoke all on function public.crm_can_edit_establishment(uuid) from public, anon;
grant execute on function public.crm_can_edit_establishment(uuid) to authenticated;

drop policy "Authenticated users can insert contacts" on public.contacts;
drop policy "Authenticated users can update contacts" on public.contacts;
drop policy "Authenticated users can delete contacts" on public.contacts;
drop policy "Authenticated users can view all contacts" on public.contacts;
create policy "Actifs consultent les contacts"
  on public.contacts for select to authenticated
  using (exists(select 1 from public.profiles where id=(select auth.uid()) and actif));
create policy "Contacts ajoutés par le portefeuille"
  on public.contacts for insert to authenticated
  with check (public.crm_can_edit_establishment(etablissement_id));
create policy "Contacts édités par le portefeuille"
  on public.contacts for update to authenticated
  using (public.crm_can_edit_establishment(etablissement_id))
  with check (public.crm_can_edit_establishment(etablissement_id));
create policy "Contacts supprimés par le portefeuille"
  on public.contacts for delete to authenticated
  using (public.crm_can_edit_establishment(etablissement_id));

drop policy "Authenticated users can insert competitors history" on public.competitors_history;
drop policy "Authenticated users can update competitors history" on public.competitors_history;
drop policy "Authenticated users can delete competitors history" on public.competitors_history;
drop policy "Authenticated users can view all competitors history" on public.competitors_history;
create policy "Actifs consultent les tarifs concurrents"
  on public.competitors_history for select to authenticated
  using (exists(select 1 from public.profiles where id=(select auth.uid()) and actif));
create policy "Tarifs concurrents ajoutés par le portefeuille"
  on public.competitors_history for insert to authenticated
  with check (public.crm_can_edit_establishment(etablissement_id));
create policy "Tarifs concurrents édités par le portefeuille"
  on public.competitors_history for update to authenticated
  using (public.crm_can_edit_establishment(etablissement_id))
  with check (public.crm_can_edit_establishment(etablissement_id));
create policy "Tarifs concurrents supprimés par le portefeuille"
  on public.competitors_history for delete to authenticated
  using (public.crm_can_edit_establishment(etablissement_id));

-- Couvre les accès REST et les écritures service_role des fonctions Edge.
create function public.guard_crm_establishment_write()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if current_user = 'postgres' then return new; end if;

  if tg_op = 'INSERT' then
    if new.statut = 'client' or new.client_triggered_by is not null
      or new.client_triggered_at is not null or new.converted_by is not null
      or new.client_conversion_history <> '[]'::jsonb then
      raise exception using errcode = '42501', message = 'Créez la fiche avant de valider sa conversion.';
    end if;
    if new.agency_client_id is not null or new.erp_client_code is not null then
      raise exception using errcode = '42501', message = 'Utilisez le rapprochement agence.';
    end if;
  else
    if (new.client_triggered_by,new.client_triggered_at,new.converted_by,new.client_conversion_history)
        is distinct from (old.client_triggered_by,old.client_triggered_at,old.converted_by,old.client_conversion_history)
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

create trigger guard_crm_establishment_write
  before insert or update on public.establishments
  for each row execute function public.guard_crm_establishment_write();

create function public.guard_crm_planning_write()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if current_user in ('postgres','service_role') then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    if old.planning_synced_at is not null or old.chiffre_affaires_estime_planning <> 0 then
      raise exception using errcode = '42501', message = 'Un planning importé ne peut pas être supprimé depuis le CRM.';
    end if;
    return old;
  end if;
  if (tg_op = 'INSERT' and (new.planning_synced_at is not null
      or new.chiffre_affaires_estime_planning <> 0 or new.marge_estimee_planning is not null))
    or (tg_op = 'UPDATE' and (new.planning_synced_at,new.chiffre_affaires_estime_planning,new.marge_estimee_planning)
      is distinct from (old.planning_synced_at,old.chiffre_affaires_estime_planning,old.marge_estimee_planning))
    or (tg_op = 'UPDATE' and (old.planning_synced_at is not null or old.chiffre_affaires_estime_planning <> 0)
      and (new.etablissement_id,new.period_code,new.user_id) is distinct from (old.etablissement_id,old.period_code,old.user_id)) then
    raise exception using errcode = '42501', message = 'Le planning importé est en lecture seule.';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_crm_planning_write() from public, anon, authenticated;
create trigger guard_crm_planning_write
  before insert or update or delete on public.previsions_clients
  for each row execute function public.guard_crm_planning_write();

create function public.convert_crm_establishment(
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
  beneficiary uuid;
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
  if p_kind = 'apporte' and not direction then
    raise exception using errcode = '42501', message = 'La direction valide l’éligibilité aux primes.';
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
    beneficiary := fiche.commercial_id;
  end if;

  update public.establishments e set statut='client', actif=true, converted_by=caller,
    client_triggered_by=case when p_kind='apporte' then beneficiary else fiche.client_triggered_by end,
    client_triggered_at=case when p_kind='apporte' then conversion_time
      when fiche.client_triggered_by is not null then fiche.client_triggered_at
      else coalesce(fiche.client_triggered_at,conversion_time) end,
    client_conversion_history=e.client_conversion_history || jsonb_build_array(jsonb_build_object(
      'at',conversion_time,'by',caller,'kind',p_kind,'commercial_id',fiche.commercial_id,
      'manual_evidence',case when p_kind='apporte' and historical then left(evidence,1000) end))
  where e.id=fiche.id;
  return query select conversion_time, beneficiary;
end;
$$;
revoke all on function public.convert_crm_establishment(uuid,text,text) from public, anon;
grant execute on function public.convert_crm_establishment(uuid,text,text) to authenticated;
