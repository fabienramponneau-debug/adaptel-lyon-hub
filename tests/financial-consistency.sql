-- À exécuter dans une transaction de recette annulée, après la migration de cohérence.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-000000000201', 'finance-direction@example.invalid', '{"role":"admin"}'),
  ('00000000-0000-4000-8000-000000000202', 'finance-portefeuille@example.invalid', '{}'),
  ('00000000-0000-4000-8000-000000000203', 'finance-beneficiaire@example.invalid', '{}');

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000201', true);
insert into public.establishments (id, nom, commercial_id, client_triggered_by, client_triggered_at)
values ('00000000-0000-4000-8000-000000000204', 'Recette cohérence',
  '00000000-0000-4000-8000-000000000202', '00000000-0000-4000-8000-000000000203', '2026-01-01');

select set_config('request.jwt.claim.sub', '', true);
set local role service_role;
insert into public.performances_clients
  (id, user_id, etablissement_id, period_code, source, statut_cloture,
   chiffre_affaires, marge, marge_apres_cet, heures_facturees, prime_taux, prime_montant)
values
  ('00000000-0000-4000-8000-000000000205', '00000000-0000-4000-8000-000000000202',
    '00000000-0000-4000-8000-000000000204', '2026-09', 'agence', 'confirme', 500, 100, 60, 25, null, null),
  ('00000000-0000-4000-8000-000000000206', '00000000-0000-4000-8000-000000000202',
    '00000000-0000-4000-8000-000000000204', '2026-10', 'agence', 'confirme', 500, 100, 60, 25, 0, 0);

update public.performances_clients set marge = 200
  where id = '00000000-0000-4000-8000-000000000205';
insert into public.agency_bridge_journal (request_id, direction, operation, status, response_body, started_at)
values
  (gen_random_uuid(), 'crm_vers_agence', 'list_monthly_actuals', 'success',
   '{"crmCoverageVerified":true,"erpMonths":[{"periodCode":"2026-10","revenue":700,"marginBeforeCet":180,"marginAfterCet":150,"hoursBilled":36,"confirmedAgencyClientIds":["00000000-0000-4000-8000-000000000207"],"unmatchedErpRows":1}]}', '2026-11-01'),
  (gen_random_uuid(), 'crm_vers_agence', 'list_monthly_actuals', 'success',
   '{"erpMonths":[{"periodCode":"2026-10","revenue":999}]}', '2026-11-02');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000202', true);
do $$
begin
  if has_column_privilege('public.performances_clients', 'prime_montant', 'SELECT')
     or has_column_privilege('public.performances_clients', 'prime_taux', 'SELECT')
     or has_column_privilege('public.performances_clients', 'prime_beneficiaire_id', 'SELECT')
     or has_column_privilege('public.financial_change_history', 'before_data', 'SELECT')
     or has_column_privilege('public.financial_change_history', 'after_data', 'SELECT') then
    raise exception 'Le portefeuille peut lire le snapshot brut de prime';
  end if;
  if (select count(id) from public.performances_clients where period_code between '2026-09' and '2026-10') <> 2 then
    raise exception 'Le portefeuille ne voit plus ses réels';
  end if;
  if public.crm_reporting_finance_v1(2026, '00000000-0000-4000-8000-000000000203')
       <> '{"commissions":[],"erpMonths":[]}'::jsonb then
    raise exception 'Le portefeuille a lu la prime d’un autre bénéficiaire ou les résultats ERP globaux';
  end if;
end;
$$;

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000203', true);
do $$
begin
  if public.crm_reporting_finance_v1(2026, null)
       <> '{"commissions":[{"period_code":"2026-09","commission":7}],"erpMonths":[]}'::jsonb then
    raise exception 'Le bénéficiaire ne voit pas uniquement sa prime figée calculée sur la marge avant CET';
  end if;
end;
$$;

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000201', true);
do $$
declare
  report jsonb := public.crm_reporting_finance_v1(2026, null);
begin
  if report->'commissions' <> '[{"period_code":"2026-09","commission":7},{"period_code":"2026-10","commission":0}]'::jsonb then
    raise exception 'La direction ne retrouve pas la prime figée ou le rattrapage a créé une prime';
  end if;
  if report->'erpMonths' <> '[{"periodCode":"2026-10","revenue":700,"marginBeforeCet":180,"marginAfterCet":150,"hoursBilled":36,"erpRows":2}]'::jsonb then
    raise exception 'Les résultats globaux confirmés incluent une couverture non vérifiée ou sont incomplets';
  end if;
  if public.crm_reporting_finance_v1(2026, '00000000-0000-4000-8000-000000000202')
       <> '{"commissions":[],"erpMonths":[]}'::jsonb then
    raise exception 'Le filtre individuel inclut le global ERP ou une prime attribuée au portefeuille';
  end if;
end;
$$;

reset role;
select set_config('request.jwt.claim.sub', '', true);
