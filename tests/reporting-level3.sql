-- Recette du reporting après migration, à exécuter dans une transaction annulée.
do $$
declare
  rep uuid;
  direction uuid;
  approved uuid := gen_random_uuid();
  pending uuid := gen_random_uuid();
  other uuid := gen_random_uuid();
  day_paris date := (statement_timestamp() at time zone 'Europe/Paris')::date;
  current_period text := to_char(day_paris,'YYYY-MM');
  previous_period text := to_char(day_paris-interval '1 month','YYYY-MM');
  earlier_period text := to_char(day_paris-interval '2 months','YYYY-MM');
  current_year integer := extract(year from day_paris);
  own_report jsonb;
  filtered_report jsonb;
  candidate jsonb;
begin
  select id into strict direction from public.profiles where actif and role='admin' order by id limit 1;
  select id into strict rep from public.profiles where actif and role='commercial' order by id limit 1;

  perform set_config('request.jwt.claim.sub',direction::text,true);
  insert into public.establishments(id,nom,statut,commercial_id,client_triggered_by,client_triggered_at,prime_status,prime_declared_at,prime_decided_at) values
    (approved,'Recette estimation approuvée','client',rep,rep,day_paris-60,'validee',now()-interval '60 days',now()-interval '40 days'),
    (pending,'Recette estimation en attente','client',rep,rep,day_paris-60,'a_valider',now()-interval '60 days',null),
    (other,'Recette estimation autre bénéficiaire','client',direction,direction,day_paris-60,'validee',now()-interval '60 days',now()-interval '40 days');
  insert into public.previsions_clients(user_id,etablissement_id,period_code,chiffre_affaires_estime_planning,planning_synced_at) values
    (rep,approved,current_period,1200,now()),(rep,pending,current_period,1200,now()),(direction,other,current_period,100,now());
  insert into public.performances_clients(user_id,etablissement_id,period_code,chiffre_affaires,marge,marge_apres_cet,statut_cloture)
    values (rep,approved,earlier_period,500,40,20,'confirme'),(rep,approved,previous_period,800,200,125,'confirme');
  insert into public.actions(user_id,etablissement_id,type,date_action,statut_action)
    values(rep,approved,'phoning',day_paris,'effectue'),(rep,approved,'visite',day_paris,'a_venir');

  perform set_config('request.jwt.claim.sub',rep::text,true);
  set local role authenticated;
  own_report := public.crm_reporting_finance_v1(current_year,rep);
  filtered_report := public.crm_reporting_finance_v1(current_year,direction);
  if own_report is distinct from filtered_report or own_report->'erpMonths'<>'[]'::jsonb then
    raise exception 'Le filtre du commercial permet de changer de périmètre';
  end if;
  select item into strict candidate from jsonb_array_elements(own_report->'commissionEstimateInputs') item
    where item->>'clientName'='Recette estimation approuvée';
  if (candidate->>'marginRate')::numeric<>0.25 or (candidate->>'planningRevenue')::numeric<>1200
    or (candidate->>'commissionRate')::numeric<>0.07 or candidate->>'lastConfirmedPeriod'<>previous_period then
    raise exception 'Le planning, le barème ou la dernière marge confirmée est incorrect';
  end if;
  if exists(select 1 from jsonb_array_elements(own_report->'commissionEstimateInputs') item
    where item->>'clientName' in ('Recette estimation en attente','Recette estimation autre bénéficiaire'))
    or (public.crm_reporting_finance_v1(current_year-1,rep)->'commissionEstimateInputs')<>'[]'::jsonb then
    raise exception 'Estimation disponible sans approbation ou hors période/périmètre';
  end if;
  if not exists(select 1 from jsonb_array_elements(own_report->'activity') item
      where item->>'period_code'=current_period and item->>'action_type'='phoning' and (item->>'done')::integer>0) then
    raise exception 'Actions réalisées absentes du reporting';
  end if;
  if has_table_privilege('authenticated','public.objectifs_financiers','UPDATE')
    or has_table_privilege('authenticated','public.objectifs_actions','INSERT')
    or not has_table_privilege('service_role','public.objectifs_financiers','UPDATE')
    or not has_table_privilege('service_role','public.objectifs_actions','INSERT') then
    raise exception 'Les écritures des objectifs ne sont pas correctement réservées au pont';
  end if;
  reset role;

  perform set_config('request.jwt.claim.sub',direction::text,true);
  set local role authenticated;
  if not exists(select 1 from jsonb_array_elements(public.crm_reporting_finance_v1(current_year,null)->'commissionEstimateInputs') item
      where item->>'clientName'='Recette estimation autre bénéficiaire')
    or exists(select 1 from jsonb_array_elements(public.crm_reporting_finance_v1(current_year,rep)->'commissionEstimateInputs') item
      where item->>'clientName'='Recette estimation autre bénéficiaire') then
    raise exception 'Le périmètre direction ne suit pas le filtre';
  end if;
  reset role;
end $$;
