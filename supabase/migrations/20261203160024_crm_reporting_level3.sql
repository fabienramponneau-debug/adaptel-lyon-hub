-- Les objectifs restent consultables selon les politiques existantes.
-- Le pont service_role reste l’unique chemin d’écriture applicatif.
revoke insert, update, delete, truncate on public.objectifs_financiers, public.objectifs_actions
  from public, anon, authenticated;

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
  scope_id uuid;
  start_period text;
  end_period text;
  current_period text := to_char(statement_timestamp() at time zone 'Europe/Paris','YYYY-MM');
  activity jsonb;
  estimate_inputs jsonb := '[]'::jsonb;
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

  scope_id := case when is_direction then p_user_id else caller_id end;
  start_period := p_year::text || '-01';
  end_period := p_year::text || '-12';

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

  with completed as (
    select to_char(a.date_action,'YYYY-MM') as period_code, a.type::text as action_type, count(*) as done
    from public.actions a
    where a.statut_action='effectue' and a.date_action>=make_date(p_year,1,1)
      and a.date_action<make_date(p_year+1,1,1)
      and (scope_id is null or a.user_id=scope_id)
      and a.type in ('visite','phoning','mailing','rdv')
    group by 1,2
  ), latest_targets as (
    select distinct on (o.user_id,o.period_code,o.action_type) o.period_code,o.action_type,o.objectif
    from public.objectifs_actions o
    where o.period_type='mois' and o.period_code between start_period and end_period
      and (scope_id is null or o.user_id=scope_id)
      and o.action_type in ('visite','phoning','mailing','rdv')
    order by o.user_id,o.period_code,o.action_type,o.updated_at desc,o.id desc
  ), monthly_targets as (
    select period_code,action_type,sum(objectif) as target from latest_targets group by 1,2
  )
  select coalesce(jsonb_agg(to_jsonb(r) order by r.period_code,r.action_type),'[]'::jsonb) into activity
  from (select period_code,action_type,coalesce(done,0) as done,target
    from completed full join monthly_targets using(period_code,action_type)) r;

  if current_period between start_period and end_period then
    with candidates as (
      select e.id,e.nom,e.client_triggered_at from public.establishments e
      where e.actif and e.statut='client' and e.prime_status='validee'
        and e.client_triggered_by is not null and e.client_triggered_at is not null
        and e.prime_decided_at<=statement_timestamp()
        and (scope_id is null or e.client_triggered_by=scope_id)
    ), past_months as (
      select r.etablissement_id,r.period_code,sum(r.chiffre_affaires) as revenue,sum(r.marge) as margin
      from public.performances_clients r join candidates c on c.id=r.etablissement_id
      where r.statut_cloture='confirme' and r.period_code<current_period
      group by 1,2
    ), last_confirmed as (
      select distinct on (etablissement_id) etablissement_id,period_code,revenue,margin
      from past_months order by etablissement_id,period_code desc
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'clientName',c.nom,
      'planningRevenue',case when f.planning_synced_at is not null then f.chiffre_affaires_estime_planning end,
      'marginRate',case when r.revenue>0 then r.margin/r.revenue end,
      'lastConfirmedPeriod',r.period_code,
      'commissionRate',public.commission_rate_v1(current_period,c.client_triggered_at)
    ) order by c.nom,c.id),'[]'::jsonb) into estimate_inputs
    from candidates c
    left join public.previsions_clients f on f.etablissement_id=c.id and f.period_code=current_period
    left join last_confirmed r on r.etablissement_id=c.id;
  end if;

  return jsonb_build_object('commissions', primes, 'erpMonths', erp_months, 'activity', activity,
    'estimatePeriod', current_period, 'commissionEstimateInputs', estimate_inputs);
end;
$$;

revoke all on function public.crm_reporting_finance_v1(integer, uuid) from public, anon;
grant execute on function public.crm_reporting_finance_v1(integer, uuid) to authenticated;
