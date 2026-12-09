-- Lecture seule du détail des primes validées.
-- Aucune table, colonne, politique ou fonction existante n'est modifiée.
create or replace function public.crm_commission_details_v1(p_year integer, p_user_id uuid default null)
returns table (
  period_code text,
  etablissement_id uuid,
  nom text,
  chiffre_affaires numeric,
  marge numeric,
  prime_taux numeric,
  prime_montant numeric,
  prime_beneficiaire_id uuid
)
language plpgsql
stable
security definer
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
  select
    performance.period_code,
    performance.etablissement_id,
    coalesce(establishment.nom, '')::text,
    performance.chiffre_affaires::numeric,
    performance.marge::numeric,
    performance.prime_taux::numeric,
    performance.prime_montant::numeric,
    performance.prime_beneficiaire_id
  from public.performances_clients performance
  left join public.establishments establishment
    on establishment.id = performance.etablissement_id
  where performance.statut_cloture = 'confirme'
    and performance.prime_montant is not null
    and performance.period_code between p_year::text || '-01' and p_year::text || '-12'
    and (effective_user_id is null or performance.prime_beneficiaire_id = effective_user_id)
  order by performance.period_code, establishment.nom nulls last, performance.etablissement_id;
end;
$$;

revoke all on function public.crm_commission_details_v1(integer, uuid) from public, anon;
grant execute on function public.crm_commission_details_v1(integer, uuid) to authenticated;
