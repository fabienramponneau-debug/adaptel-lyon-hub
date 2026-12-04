-- À exécuter avec la migration dans une transaction annulée.
do $$
declare
  admin_id uuid;
  rep uuid;
  actor uuid := gen_random_uuid();
  request_id uuid;
  agency_fixture_id uuid := gen_random_uuid();
  rep_fixture_id uuid := gen_random_uuid();
  code text := gen_random_uuid()::text;
  scope_id uuid;
  sales_id uuid;
  result jsonb;
  snapshot text;
  period text := '2098-01';
  user_agency_id uuid := gen_random_uuid();
  payload jsonb;
  profile_fields jsonb;
begin
  select id into strict admin_id from public.profiles where actif and role='admin' order by id limit 1;
  select id into strict rep from public.profiles where actif and role='commercial' order by id limit 1;
  select md5(jsonb_agg(to_jsonb(p) order by p.id)::text) into snapshot
    from public.performances_clients p where p.period_code='2026-10' and p.statut_cloture='confirme';
  if (select count(*) from public.performances_clients where period_code='2026-10' and statut_cloture='confirme')<>30 then
    raise exception 'Les 30 réels confirmés d’octobre sont attendus.';
  end if;
  select jsonb_build_object('activityId',(select id from public.parametrages where categorie='activite' order by id limit 1),
    'sectorId',(select id from public.parametrages where categorie='secteur' order by id limit 1)) into profile_fields;
  set local role service_role;
  request_id := gen_random_uuid();
  insert into public.agency_bridge_journal (request_id,direction,operation,actor_agency_user_id,actor_name)
    values(request_id,'agence_vers_crm','create_crm_establishment_from_agency',actor,'Direction recette');
  result := public.crm_manage_linked_establishment(request_id,'create_crm_establishment_from_agency',jsonb_build_object(
    'agencyClientId',agency_fixture_id,'erpClientCode',code,'nom','Recette portefeuille Agence',
    'statut','client','conversionKind','historique','isAgency',true) || profile_fields);
  scope_id := (result->>'id')::uuid;
  if not exists(select 1 from public.establishments where id=scope_id and is_agency and commercial_id is null
    and statut='client' and agency_client_id=agency_fixture_id::text and client_triggered_by is null and prime_status='historique'
    and client_conversion_history->-1->>'agencyUserId'=actor::text) then
    raise exception 'Création, liaison et conversion Agence attendues.';
  end if;

  request_id := gen_random_uuid();
  insert into public.agency_bridge_journal (request_id,direction,operation,actor_agency_user_id,actor_name)
    values(request_id,'agence_vers_crm','create_crm_establishment_from_agency',actor,'Direction recette');
  payload := jsonb_build_object('agencyClientId',rep_fixture_id,'erpClientCode',code,'nom','Recette attribution',
    'statut','client','conversionKind','apporte','commercialId',rep,'manualEvidence','Contrôle fictif recette des douze mois') || profile_fields;
  begin
    perform public.crm_manage_linked_establishment(request_id,'create_crm_establishment_from_agency',payload);
    raise exception 'Création avec matricule dupliqué autorisée.';
  exception when unique_violation then null;
  end;
  if exists(select 1 from public.establishments where agency_client_id=rep_fixture_id::text) then
    raise exception 'Une fiche a subsisté après échec de la création.';
  end if;
  result := public.crm_manage_linked_establishment(request_id,'create_crm_establishment_from_agency',
    payload || jsonb_build_object('erpClientCode',code||'-rep'));
  sales_id := (result->>'id')::uuid;
  if not exists(select 1 from public.establishments where id=sales_id and prime_status='a_valider' and client_triggered_by=rep
    and prime_declared_at is not null and client_conversion_history->-1->>'needs_history_review'='true') then
    raise exception 'L’apport doit reprendre le contrôle historique et attendre la direction.';
  end if;

  request_id := gen_random_uuid();
  insert into public.agency_bridge_journal (request_id,direction,operation,actor_agency_user_id,actor_name)
    values(request_id,'agence_vers_crm','update_crm_erp_code',actor,'Direction recette');
  begin
    perform public.crm_manage_linked_establishment(request_id,'update_crm_erp_code',
      jsonb_build_object('establishmentId',sales_id,'erpClientCode',upper(code)));
    raise exception 'Matricule normalisé en doublon autorisé.';
  exception when unique_violation then null;
  end;
  perform public.crm_manage_linked_establishment(request_id,'update_crm_erp_code',
    jsonb_build_object('establishmentId',sales_id,'agencyClientId',rep_fixture_id,'erpClientCode',code||'-corrige'));
  if not exists(select 1 from public.establishments where id=sales_id and agency_client_id=rep_fixture_id::text
    and commercial_id=rep and erp_client_code=code||'-corrige' and prime_status='a_valider') then
    raise exception 'La correction du matricule modifie un autre champ.';
  end if;
  request_id := gen_random_uuid();
  insert into public.agency_bridge_journal (request_id,direction,operation,actor_agency_user_id,actor_name)
    values(request_id,'agence_vers_crm','set_crm_commercial',actor,'Direction recette');
  perform public.crm_manage_linked_establishment(request_id,'set_crm_commercial',
    jsonb_build_object('establishmentId',sales_id,'isAgency',true));
  if not exists(select 1 from public.establishment_assignment_history where etablissement_id=sales_id
    and previous_commercial_id=rep and new_commercial_id is null and new_is_agency and not previous_is_agency
    and changed_by is null and actor_agency_user_id=actor and actor_name='Direction recette')
    or not exists(select 1 from public.establishments where id=sales_id and client_triggered_by is null
      and client_conversion_history->-1->>'decision'='refusee') then
    raise exception 'La réattribution et le refus doivent être tracés.';
  end if;

  insert into public.previsions_clients(user_id,etablissement_id,period_code,chiffre_affaires_estime_planning,planning_synced_at)
    values(null,scope_id,period,880,clock_timestamp());
  insert into public.performances_clients(user_id,etablissement_id,period_code,chiffre_affaires,marge,marge_apres_cet,
    heures_facturees,source,agency_client_id,statut_cloture,cloture_at)
    values(null,scope_id,period,500,125,110,50,'agence',agency_fixture_id::text,'confirme',clock_timestamp());
  if not exists(select 1 from public.performances_clients where etablissement_id=scope_id and user_id is null
    and chiffre_affaires=500 and marge=125 and marge_apres_cet=110 and heures_facturees=50
    and prime_montant=0 and prime_taux=0 and prime_beneficiaire_id is null) then
    raise exception 'Le réel Agence doit être complet avec une prime nulle.';
  end if;
  reset role;
  perform set_config('request.jwt.claim.sub',rep::text,true);
  set local role authenticated;
  if exists(select 1 from public.performances_clients where etablissement_id=scope_id)
    or exists(select 1 from public.previsions_clients where etablissement_id=scope_id) then
    raise exception 'Un commercial voit les finances du portefeuille Agence.';
  end if;
  begin
    update public.establishments set commercial_id=rep,is_agency=false where id=scope_id;
    raise exception 'Un commercial peut récupérer une fiche Agence.';
  exception when insufficient_privilege then null;
  end;
  if has_function_privilege('authenticated','public.crm_manage_linked_establishment(uuid,text,jsonb)','execute') then
    raise exception 'Le navigateur CRM a accès aux mutations privées du pont.';
  end if;
  reset role;
  perform set_config('request.jwt.claim.sub',admin_id::text,true);
  set local role authenticated;
  insert into public.establishments(id,nom,is_agency) values(user_agency_id,'Recette conversion CRM Agence',true);
  perform public.convert_crm_establishment(user_agency_id,'historique');
  if not exists(select 1 from public.establishments where id=user_agency_id and statut='client' and prime_status='historique')
    or not exists(select 1 from public.establishment_assignment_history where etablissement_id=user_agency_id
      and changed_by=admin_id and new_is_agency) then
    raise exception 'L’administrateur CRM ne peut pas convertir une fiche Agence ou son attribution est sans auteur.';
  end if;
  if (select sum(chiffre_affaires) from public.performances_clients where etablissement_id=scope_id and user_id is null)<>500
    or (select sum(chiffre_affaires_estime_planning) from public.previsions_clients where etablissement_id=scope_id and user_id is null)<>880 then
    raise exception 'Les lignes Agence doivent remonter pour la direction.';
  end if;
  reset role;
  if snapshot is distinct from (select md5(jsonb_agg(to_jsonb(p) order by p.id)::text)
    from public.performances_clients p where p.period_code='2026-10' and p.statut_cloture='confirme') then
    raise exception 'Un réel ou une prime confirmée d’octobre a changé.';
  end if;
end $$;
