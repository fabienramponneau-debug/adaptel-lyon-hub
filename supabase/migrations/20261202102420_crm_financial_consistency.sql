-- Les primes se lisent exclusivement par RPC filtrée sur le bénéficiaire.
-- Les instantanés bruts d’audit restent intacts et accessibles au service.
revoke select on public.performances_clients from public, anon, authenticated;
revoke select (prime_beneficiaire_id, prime_taux, prime_montant)
  on public.performances_clients from public, anon, authenticated;
grant select (agency_client_id, chiffre_affaires, cloture_at, cloture_by,
  commentaire, created_at, etablissement_id, id, heures_facturees, marge,
  marge_apres_cet, period_code, source, statut_cloture, updated_at, user_id)
  on public.performances_clients to authenticated;

revoke select on public.financial_change_history from public, anon, authenticated;
revoke select (before_data, after_data)
  on public.financial_change_history from public, anon, authenticated;
grant select (id, record_type, record_id, operation, user_id, etablissement_id,
  period_code, changed_by, change_source, changed_at)
  on public.financial_change_history to authenticated;

create or replace function public.freeze_performance_commission_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  beneficiary_id uuid;
  triggered_at timestamptz;
  applied_rate numeric;
begin
  if new.statut_cloture <> 'confirme' then
    if tg_op = 'UPDATE' and old.statut_cloture = 'confirme' then
      new.prime_beneficiaire_id := null;
      new.prime_taux := null;
      new.prime_montant := null;
    end if;
    return new;
  end if;

  -- Une ligne deja confirmee conserve son snapshot, meme si le bareme,
  -- l'attribution ou le beneficiaire courant change ensuite.
  if tg_op = 'UPDATE' and old.statut_cloture = 'confirme' then
    new.prime_beneficiaire_id := old.prime_beneficiaire_id;
    new.prime_taux := old.prime_taux;
    new.prime_montant := old.prime_montant;
    return new;
  end if;

  -- Le service CRM marque les compléments d’un mois déjà synchronisé.
  if tg_op = 'INSERT' and new.source = 'agence'
     and current_setting('role', true) = 'service_role' and auth.uid() is null
     and new.prime_taux = 0 and new.prime_montant = 0 then
    new.prime_beneficiaire_id := null;
    return new;
  end if;

  select e.client_triggered_by, e.client_triggered_at
    into beneficiary_id, triggered_at
  from public.establishments e
  where e.id = new.etablissement_id;

  applied_rate := public.commission_rate_v1(new.period_code, triggered_at);
  new.prime_beneficiaire_id := beneficiary_id;
  new.prime_taux := applied_rate;
  new.prime_montant := case
    when beneficiary_id is null or applied_rate = 0 then 0
    else round(greatest(new.marge, 0) * applied_rate, 2)
  end;
  return new;
end;
$$;

-- Réutilise la RPC de prime existante et le journal privé du pont.
-- La couverture globale n’est jamais exposée aux commerciaux.
create or replace function public.crm_reporting_finance_v1(p_year integer, p_user_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  caller_id uuid := auth.uid();
  is_direction boolean;
  primes jsonb;
  erp_months jsonb := '[]'::jsonb;
begin
  if caller_id is null or p_year is null or p_year not between 2020 and 2100 then
    raise exception 'Parametres de reporting invalides.';
  end if;
  select p.role = 'admin' into is_direction
    from public.profiles p where p.id = caller_id and p.actif;
  if not found then
    raise exception 'Compte CRM inactif.';
  end if;

  select coalesce(jsonb_agg(to_jsonb(c) order by c.period_code), '[]'::jsonb) into primes
    from public.crm_commission_totals_v1(p_year, p_user_id) c;

  if is_direction and p_user_id is null then
    select coalesce(jsonb_agg(s.data order by s.period), '[]'::jsonb) into erp_months
    from (
      select distinct on (m.data->>'periodCode') m.data->>'periodCode' as period,
        jsonb_build_object(
          'periodCode', m.data->'periodCode',
          'revenue', m.data->'revenue',
          'marginBeforeCet', m.data->'marginBeforeCet',
          'marginAfterCet', m.data->'marginAfterCet',
          'hoursBilled', m.data->'hoursBilled',
          'erpRows', jsonb_array_length(m.data->'confirmedAgencyClientIds') + (m.data->>'unmatchedErpRows')::integer
        ) as data
      from public.agency_bridge_journal j
      cross join lateral jsonb_array_elements(
        case when j.response_body->>'crmCoverageVerified' = 'true'
          and jsonb_typeof(j.response_body->'erpMonths') = 'array'
          then j.response_body->'erpMonths' else '[]'::jsonb end
      ) m(data)
      where j.direction = 'crm_vers_agence' and j.operation = 'list_monthly_actuals'
        and j.status = 'success'
        and m.data->>'periodCode' between p_year::text || '-01' and p_year::text || '-12'
      order by m.data->>'periodCode', j.started_at desc, j.id
    ) s;
  end if;

  return jsonb_build_object('commissions', primes, 'erpMonths', erp_months);
end;
$$;

revoke all on function public.crm_reporting_finance_v1(integer, uuid) from public, anon;
grant execute on function public.crm_reporting_finance_v1(integer, uuid) to authenticated;
