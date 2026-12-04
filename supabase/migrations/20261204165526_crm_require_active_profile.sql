-- Un filtre restrictif complète les politiques CRM existantes.
-- Pour un profil actif, toutes les politiques préexistantes restent inchangées.
create schema crm_access_private;
revoke all on schema crm_access_private from public, anon, authenticated;
grant usage on schema crm_access_private to authenticated;

-- Examiner uniquement le profil de l'appelant. SECURITY DEFINER évite la
-- récursion lorsqu'une politique sur profiles applique elle-même ce contrôle.
create function crm_access_private.current_profile_is_active()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p where p.id = (select auth.uid()) and p.actif is true
  );
$$;
revoke all on function crm_access_private.current_profile_is_active() from public, anon, authenticated;
grant execute on function crm_access_private.current_profile_is_active() to authenticated;

do $$
declare
  relation_name text;
begin
  foreach relation_name in array array[
    'public.actions', 'public.competitors_history', 'public.contacts',
    'public.establishment_assignment_history', 'public.establishments', 'public.expense_adjustments',
    'public.expense_categories', 'public.expense_change_history', 'public.expense_items',
    'public.expense_period_history', 'public.expense_periods', 'public.expense_trip_actions',
    'public.expense_trip_legs', 'public.expense_trips', 'public.expense_vehicles',
    'public.financial_change_history', 'public.mileage_rate_brackets', 'public.objectifs_actions',
    'public.objectifs_financiers', 'public.parametrages', 'public.performances_clients',
    'public.previsions_clients', 'public.profiles', 'public.suggestions',
    'storage.objects'
  ] loop
    if not exists (select 1 from pg_catalog.pg_class where oid = to_regclass(relation_name) and relrowsecurity) then
      raise exception 'Table CRM absente ou sans RLS : %', relation_name;
    end if;
    execute format(
      'create policy crm_requires_active_profile on %s as restrictive for all to authenticated
       using ((select crm_access_private.current_profile_is_active()))
       with check ((select crm_access_private.current_profile_is_active()))',
      relation_name
    );
  end loop;
end;
$$;

-- Ce RPC lit les primes sous SECURITY DEFINER et ne traverse donc pas la RLS.
create or replace function public.crm_commission_totals_v1(p_year integer, p_user_id uuid default null)
returns table(period_code text, commission numeric)
language plpgsql stable security definer
set search_path = pg_catalog, public
as $$
declare
  caller_id uuid := auth.uid();
  caller_is_admin boolean;
  effective_user_id uuid;
begin
  if caller_id is null or p_year < 2020 or p_year > 2100 then
    raise exception 'Parametres de reporting invalides.';
  end if;
  select p.role = 'admin' into caller_is_admin
  from public.profiles p where p.id = caller_id and p.actif is true;
  if not found then
    raise exception using errcode = '42501', message = 'Compte CRM inactif.';
  end if;
  effective_user_id := case when caller_is_admin then p_user_id else caller_id end;

  return query
  select performance.period_code, sum(coalesce(performance.prime_montant, 0))::numeric
  from public.performances_clients performance
  where performance.statut_cloture = 'confirme'
    and performance.period_code between p_year::text || '-01' and p_year::text || '-12'
    and (effective_user_id is null or performance.prime_beneficiaire_id = effective_user_id)
  group by performance.period_code
  order by performance.period_code;
end;
$$;
