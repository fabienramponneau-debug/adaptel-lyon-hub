-- Les primes commencent en 2027-01. Le barème déjà en place garde ses taux ;
-- seule sa date d'effet passe de 1900-01 à 2027-01. Avant cette date,
-- freeze_performance_commission_v1 fige 0, sans bénéficiaire.

update public.commission_rules rule
set effective_from = '2027-01'
where rule.effective_from < '2027-01'
  and not exists (
    select 1 from public.commission_rules existing
    where existing.effective_from = '2027-01'
      and existing.month_from = rule.month_from
  );

create or replace function public.freeze_performance_commission_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  beneficiary_id uuid;
  triggered_at timestamptz;
  approved_at timestamptz;
  applied_rate numeric;
begin
  -- Le snapshot est figé dès la première clôture, y compris si le mois est rouvert.
  if tg_op = 'UPDATE' and (old.statut_cloture = 'confirme' or old.prime_montant is not null) then
    new.prime_beneficiaire_id := old.prime_beneficiaire_id;
    new.prime_taux := old.prime_taux;
    new.prime_montant := old.prime_montant;
    return new;
  end if;
  if new.statut_cloture <> 'confirme' then
    new.prime_beneficiaire_id := null;
    new.prime_taux := null;
    new.prime_montant := null;
    return new;
  end if;

  if (tg_op = 'INSERT' and new.source = 'agence' and current_setting('role', true) = 'service_role'
        and auth.uid() is null and new.prime_taux = 0 and new.prime_montant = 0)
    or (tg_op = 'UPDATE' and exists(
      select 1 from public.financial_change_history h where h.record_type = 'performance_client'
        and h.etablissement_id = new.etablissement_id and h.period_code = new.period_code and h.record_id = new.id
        and (h.before_data->>'statut_cloture' = 'confirme' or h.after_data->>'statut_cloture' = 'confirme')
    )) then
    new.prime_beneficiaire_id := null;
    new.prime_taux := 0;
    new.prime_montant := 0;
    return new;
  end if;

  -- Aucun barème ne s'applique avant sa date d'effet (2027-01).
  if not exists (
    select 1 from public.commission_rules rule
    where rule.effective_from <= new.period_code
  ) then
    new.prime_beneficiaire_id := null;
    new.prime_taux := 0;
    new.prime_montant := 0;
    return new;
  end if;

  select e.client_triggered_by, e.client_triggered_at, e.prime_decided_at
    into beneficiary_id, triggered_at, approved_at
  from public.establishments e
  where e.id = new.etablissement_id and e.prime_status = 'validee' and not e.is_agency
  for share;
  if new.user_id is null or beneficiary_id is null or approved_at is null or clock_timestamp() < approved_at
    or new.period_code < to_char(approved_at at time zone 'Europe/Paris', 'YYYY-MM')
    or (new.source = 'agence' and new.cloture_at is null)
    or coalesce(new.cloture_at, statement_timestamp()) <= approved_at then
    new.prime_beneficiaire_id := null;
    new.prime_taux := 0;
    new.prime_montant := 0;
    return new;
  end if;

  applied_rate := public.commission_rate_v1(new.period_code, triggered_at);
  new.prime_beneficiaire_id := beneficiary_id;
  new.prime_taux := applied_rate;
  new.prime_montant := round(greatest(new.marge, 0) * applied_rate, 2);
  return new;
end;
$$;

-- Le trigger recopierait l'ancien snapshot. On le suspend le temps du rattrapage.
alter table public.performances_clients disable trigger freeze_performance_commission_v1;

update public.performances_clients
set prime_beneficiaire_id = null,
    prime_taux = 0,
    prime_montant = 0
where period_code < '2027-01'
  and (
    prime_beneficiaire_id is not null
    or prime_taux is distinct from 0
    or prime_montant is distinct from 0
  );

alter table public.performances_clients enable trigger freeze_performance_commission_v1;

do $$
begin
  if exists (
    select 1 from public.commission_rules where effective_from < '2027-01'
  ) or not exists (
    select 1 from public.commission_rules where effective_from = '2027-01' and month_from = 1
  ) then
    raise exception 'Le barème ne prend pas effet en 2027-01.';
  end if;
  if exists (
    select 1 from public.performances_clients
    where period_code < '2027-01'
      and (
        prime_beneficiaire_id is not null
        or coalesce(prime_taux, 0) <> 0
        or coalesce(prime_montant, 0) <> 0
      )
  ) then
    raise exception 'Une prime subsiste avant 2027-01.';
  end if;
end $$;
