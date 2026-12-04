-- Recette sur fiches fictives à exécuter dans une transaction qui se termine par ROLLBACK.
do $$
<<qa>>
declare
  actor uuid := gen_random_uuid();
  rep uuid;
  keep_id uuid := gen_random_uuid();
  absorb_id uuid;
  erp_id uuid := gen_random_uuid();
  prime_id uuid := gen_random_uuid();
  different_links_id uuid := gen_random_uuid();
  forecast_conflict_id uuid := gen_random_uuid();
  ref_activity uuid;
  ref_sector uuid;
  ref_group uuid;
  request_id uuid;
  result jsonb;
  linked_agency_id text := gen_random_uuid()::text;
  erp_code text := 'recette-'||gen_random_uuid()::text;
  suffix text := substring(gen_random_uuid()::text,1,8);
  creation jsonb;
  snapshot text;
  similar_id uuid := gen_random_uuid();
  forecast_id uuid := gen_random_uuid();
begin
  select id into strict rep from public.profiles where actif and role='commercial' order by id limit 1;
  select id into strict ref_activity from public.parametrages where categorie='activite' order by id limit 1;
  select id into strict ref_sector from public.parametrages where categorie='secteur' order by id limit 1;
  select id into strict ref_group from public.parametrages where categorie='groupe' order by id limit 1;
  select md5(jsonb_agg(to_jsonb(p) order by p.id)::text) into snapshot from public.performances_clients p
    where p.period_code='2026-10' and p.statut_cloture='confirme';

  insert into public.establishments(id,nom,ville,siret) values
    (keep_id,'Recette Hôtel Saint-genis de l’Orme '||suffix,'Vérification',left(replace(gen_random_uuid()::text,'-',''),14)),
    (similar_id,'Recette Hotel Saint-genis de l Ormes '||suffix,'Vérification',null),
    (erp_id,'Recette refus ERP '||suffix,null,null),
    (forecast_conflict_id,'Recette conflit prévision '||suffix,null,null);
  insert into public.establishments(id,nom,agency_client_id) values(different_links_id,'Recette lien incompatible '||suffix,gen_random_uuid()::text);
  insert into public.establishments(id,nom,statut,client_triggered_by,client_triggered_at,prime_status,prime_declared_at)
    values(prime_id,'Recette prime '||suffix,'client',rep,current_date,'a_valider',clock_timestamp());
  insert into public.performances_clients(etablissement_id,user_id,period_code,chiffre_affaires,marge,source)
    values(erp_id,rep,'2098-01',100,20,'agence');

  perform set_config('request.jwt.claim.sub',rep::text,true);
  set local role authenticated;
  if not exists(select 1 from public.search_crm_establishments('hotel saint genis '||suffix) r where r->>'id'=keep_id::text)
    or not exists(select 1 from public.search_crm_establishments('genis orme HOTEL '||suffix) r where r->>'id'=keep_id::text)
    or not exists(select 1 from public.search_crm_establishments('saintgenis lorme verification '||suffix) r where r->>'id'=keep_id::text)
    or not exists(select 1 from public.search_crm_establishments((select siret from public.establishments where id=keep_id)) r where r->>'id'=keep_id::text)
    or exists(select 1 from public.search_crm_establishments('hotel motabsent '||suffix) r where r->>'id'=keep_id::text)
    or (select count(*) from public.search_crm_establishments('o'))>30 then
    raise exception 'Recherche normalisée, droits ou limite incorrects.';
  end if;
  if has_function_privilege('authenticated','public.list_crm_duplicate_groups()','execute')
    or has_function_privilege('authenticated','public.merge_crm_establishments(uuid,uuid,uuid,boolean)','execute') then
    raise exception 'Une opération admin du pont est accessible au navigateur.';
  end if;
  reset role;
  perform set_config('request.jwt.claim.sub','',true);
  set local role service_role;
  request_id := gen_random_uuid();
  insert into public.agency_bridge_journal(request_id,direction,operation,actor_agency_user_id,actor_name)
    values(request_id,'agence_vers_crm','create_crm_establishment_from_agency',actor,'Direction recette');
  creation := jsonb_build_object('agencyClientId',linked_agency_id,'erpClientCode',erp_code,
    'nom','Recette Hotel Saint-genis de l Orme '||suffix,'statut','client','conversionKind','historique',
    'commercialId',rep,'activityId',ref_activity,'sectorId',ref_sector,'groupId',ref_group);
  begin
    perform public.crm_manage_linked_establishment(request_id,'create_crm_establishment_from_agency',creation-'activityId');
    raise exception 'Création sans activité autorisée.';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.crm_manage_linked_establishment(request_id,'create_crm_establishment_from_agency',creation-'sectorId');
    raise exception 'Création sans secteur autorisée.';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.crm_manage_linked_establishment(request_id,'create_crm_establishment_from_agency',creation||jsonb_build_object('activityId',ref_group));
    raise exception 'Mauvaise catégorie acceptée.';
  exception when invalid_parameter_value then null;
  end;
  result := public.crm_manage_linked_establishment(request_id,'create_crm_establishment_from_agency',creation);
  absorb_id := (result->>'id')::uuid;
  if not exists(select 1 from public.establishments e where id=absorb_id and e.statut='client' and e.agency_client_id=linked_agency_id
      and e.commercial_id=rep and e.activite_id=ref_activity and e.secteur_id=ref_sector and e.groupe_id=ref_group) then
    raise exception 'Création, profil et liaison doivent être atomiques.';
  end if;
  if not exists(select 1 from public.search_crm_establishments('hotel saint genis '||suffix) r where r->>'id'=absorb_id::text) then
    raise exception 'La recherche CRM ne retrouve pas la fiche créée par le pont.';
  end if;
  if not exists(select 1 from public.search_crm_establishments(upper(erp_code)) r where r->>'id'=absorb_id::text)
    or exists(select 1 from public.search_crm_establishments(upper(erp_code),true) r where r->>'id'=absorb_id::text)
    or not exists(select 1 from public.search_crm_establishments('saint genis hotel '||suffix,true) r where r->>'id'=keep_id::text) then
    raise exception 'Le matricule ou le périmètre des fiches à rapprocher est incorrect.';
  end if;

  request_id := gen_random_uuid();
  insert into public.agency_bridge_journal(request_id,direction,operation,actor_agency_user_id,actor_name)
    values(request_id,'agence_vers_crm','update_crm_establishment_profile',actor,'Direction recette');
  perform public.crm_manage_linked_establishment(request_id,'update_crm_establishment_profile',
    jsonb_build_object('establishmentId',absorb_id,'groupId',null,'commercialId',null,'erpClientCode','intrus'));
  if not exists(select 1 from public.establishments e where e.id=absorb_id and e.groupe_id is null
    and e.activite_id=ref_activity and e.secteur_id=ref_sector and e.commercial_id=rep and e.erp_client_code=erp_code
    and e.prime_status='historique') then
    raise exception 'L’opération profil a modifié un champ non autorisé.';
  end if;

  insert into public.actions(etablissement_id,user_id,type,date_action) values(absorb_id,rep,'visite',current_date);
  insert into public.contacts(etablissement_id,nom,prenom) values(absorb_id,'Recette','Contact');
  insert into public.competitors_history(etablissement_id,concurrent_nom) values(absorb_id,'Concurrent recette');
  insert into public.previsions_clients(id,etablissement_id,user_id,period_code,chiffre_affaires_previsionnel)
    values(forecast_id,absorb_id,rep,'2098-01',150),(gen_random_uuid(),forecast_conflict_id,rep,'2098-01',220);
  if not exists (select 1 from jsonb_array_elements(public.list_crm_duplicate_groups()) groups(grp)
    where grp->'clients' @> jsonb_build_array(jsonb_build_object('id',keep_id),jsonb_build_object('id',similar_id),
      jsonb_build_object('id',absorb_id,'actions_count',1,'contacts_count',1,'actuals_count',0))) then
    raise exception 'Groupe de doublons exacts/proches ou compteurs incorrects.';
  end if;

  request_id := gen_random_uuid();
  insert into public.agency_bridge_journal(request_id,direction,operation,actor_agency_user_id,actor_name)
    values(request_id,'agence_vers_crm','merge_crm_establishments',actor,'Direction recette');
  begin
    perform public.merge_crm_establishments(request_id,keep_id,absorb_id,false);
    raise exception 'Fusion non confirmée autorisée.';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.merge_crm_establishments(request_id,different_links_id,absorb_id,true);
    raise exception 'Fusion autorisée avec des clients agence distincts.';
  exception when sqlstate 'P0004' then null;
  end;
  begin
    perform public.merge_crm_establishments(request_id,keep_id,erp_id,true);
    raise exception 'Fusion autorisée malgré des réels ERP.';
  exception when sqlstate 'P0004' then null;
  end;
  begin
    perform public.merge_crm_establishments(request_id,keep_id,prime_id,true);
    raise exception 'Fusion autorisée malgré une déclaration de prime.';
  exception when sqlstate 'P0004' then null;
  end;
  begin
    perform public.merge_crm_establishments(request_id,forecast_conflict_id,absorb_id,true);
    raise exception 'Fusion autorisée malgré deux prévisions pour le même mois.';
  exception when sqlstate 'P0004' then null;
  end;
  result := public.merge_crm_establishments(request_id,keep_id,absorb_id,true);
  if (result->>'actionsMoved')::int<>1 or (result->>'contactsMoved')::int<>1 or (result->>'forecastsMoved')::int<>1
    or (result->>'historyMoved')::int<>1 or (result->>'forecastHistoryMoved')::int<>1
    or not exists(select 1 from public.actions where etablissement_id=keep_id and user_id=rep)
    or not exists(select 1 from public.contacts where etablissement_id=keep_id)
    or not exists(select 1 from public.previsions_clients where id=forecast_id and etablissement_id=keep_id and user_id=rep
       and chiffre_affaires_previsionnel=150)
    or not exists(select 1 from public.competitors_history where etablissement_id=keep_id)
    or not exists(select 1 from public.financial_change_history where record_id=forecast_id and etablissement_id=keep_id)
    or not exists(select 1 from public.establishments where id=keep_id and actif and agency_client_id=linked_agency_id
       and erp_client_code=erp_code and commercial_id is null)
    or not exists(select 1 from public.establishments where id=absorb_id and not actif and agency_client_id is null and commercial_id=rep)
    or not exists(select 1 from public.establishment_assignment_history where etablissement_id=absorb_id and new_commercial_id=rep)
    or not exists(select 1 from public.agency_bridge_journal j where j.request_id=qa.request_id and actor_agency_user_id=actor
        and status='success' and response_body->>'absorbedId'=absorb_id::text) then
    raise exception 'Fusion, conservation des attributions ou traçabilité incorrecte.';
  end if;
  if not exists(select 1 from public.search_crm_establishments(erp_code) r where r->>'id'=keep_id::text)
    or exists(select 1 from public.search_crm_establishments('hotel saint genis '||suffix) r where r->>'id'=absorb_id::text) then
    raise exception 'La recherche doit retrouver la liaison transférée et écarter la fiche archivée.';
  end if;
  reset role;
  if (select count(*) from public.performances_clients where period_code='2026-10' and statut_cloture='confirme')<>30
    or snapshot is distinct from (select md5(jsonb_agg(to_jsonb(p) order by p.id)::text) from public.performances_clients p
      where p.period_code='2026-10' and p.statut_cloture='confirme') then
    raise exception 'Un réel confirmé d’octobre a changé.';
  end if;
end $$;
