-- À exécuter après la migration dans une transaction annulée.
do $$
declare
  rep uuid;
  direction uuid;
  client uuid := gen_random_uuid();
  historique uuid := gen_random_uuid();
  refuse uuid := gen_random_uuid();
  before_approval uuid := gen_random_uuid();
  after_approval uuid := gen_random_uuid();
  months text[] := array[
    to_char((clock_timestamp() at time zone 'Europe/Paris')-interval '2 months','YYYY-MM'),
    to_char((clock_timestamp() at time zone 'Europe/Paris')-interval '1 month','YYYY-MM'),
    to_char(clock_timestamp() at time zone 'Europe/Paris','YYYY-MM'),
    to_char((clock_timestamp() at time zone 'Europe/Paris')+interval '1 month','YYYY-MM')
  ];
  declared timestamptz;
  refused_at timestamptz;
  approval timestamptz;
  triggered date;
  actor uuid := gen_random_uuid();
  request_id uuid := gen_random_uuid();
  legacy uuid;
begin
  select id into strict direction from public.profiles where actif and role='admin' order by id limit 1;
  select id into strict rep from public.profiles where actif and role='commercial' order by id limit 1;
  select id into strict legacy from public.establishments where nom='Adagio Lyon Centre' and prime_status='a_valider';
  if not exists(select 1 from public.establishments where nom='Courtepaille Part Dieu' and prime_status='a_valider') then
    raise exception 'Courtepaille manque dans la file';
  end if;
  perform set_config('request.jwt.claim.sub',rep::text,true);
  set local role authenticated;
  insert into public.establishments(id,nom,commercial_id)
    values(client,'Recette prime apportée',rep),(historique,'Recette client historique',rep),(refuse,'Recette prime refusée',rep);
  if (select beneficiary_id is not null from public.convert_crm_establishment(client,'apporte')) then
    raise exception 'Bénéficiaire ouvert avant validation';
  end if;
  perform public.convert_crm_establishment(historique,'historique');
  perform public.convert_crm_establishment(refuse,'apporte');
  select prime_declared_at, client_triggered_at into strict declared,triggered from public.establishments
    where id=client and prime_status='a_valider' and client_triggered_by=rep;
  select prime_declared_at into strict refused_at from public.establishments where id=refuse;
  begin
    update public.establishments set prime_status='validee', prime_decided_at=clock_timestamp() where id=client;
    raise exception 'Le commercial peut approuver directement';
  exception when insufficient_privilege then null;
  end;
  if has_function_privilege('authenticated','public.review_crm_commission_client(uuid,timestamptz,text,uuid,text,uuid,text)','execute')
    or has_table_privilege('authenticated','public.objectifs_financiers_agence','select') then
    raise exception 'Une opération privée est accessible au navigateur';
  end if;
  reset role;
  perform set_config('request.jwt.claim.sub','',true);
  set local role service_role;
  insert into public.performances_clients(id,user_id,etablissement_id,period_code,chiffre_affaires,marge,marge_apres_cet,source,statut_cloture,cloture_at)
    values(before_approval,rep,client,months[3],500,100,55,'agence','confirme',clock_timestamp()),
      (gen_random_uuid(),rep,historique,months[3],500,100,55,'agence','confirme',clock_timestamp()),
      (gen_random_uuid(),rep,legacy,'2026-11',500,100,55,'agence','confirme',clock_timestamp());
  if exists(select 1 from public.performances_clients where etablissement_id in (client,historique,legacy)
    and (id=before_approval or etablissement_id=historique or (etablissement_id=legacy and period_code='2026-11'))
    and (prime_montant<>0 or prime_beneficiaire_id is not null)) then
    raise exception 'Une déclaration non approuvée ou historique reçoit une prime';
  end if;
  perform public.review_crm_commission_client(client,declared,'validee',actor,'Direction recette',request_id);
  perform public.review_crm_commission_client(client,declared,'validee',actor,'Direction recette',request_id);
  perform public.review_crm_commission_client(refuse,refused_at,'refusee',actor,'Direction recette',gen_random_uuid());
  select prime_decided_at into strict approval from public.establishments where id=client
    and prime_status='validee' and client_triggered_at=triggered
    and client_conversion_history->-1->>'agencyUserId'=actor::text
    and client_conversion_history->-1->>'actor_name'='Direction recette';
  insert into public.performances_clients(id,user_id,etablissement_id,period_code,chiffre_affaires,marge,marge_apres_cet,source,statut_cloture,cloture_at)
    values(after_approval,rep,client,months[4],500,100,55,'agence','confirme',clock_timestamp()),
      (gen_random_uuid(),rep,client,months[2],500,100,55,'agence','confirme',clock_timestamp()),
      (gen_random_uuid(),rep,client,months[1],500,100,55,'agence','confirme',approval-interval '1 second'),
      (gen_random_uuid(),rep,refuse,months[4],500,100,55,'agence','confirme',clock_timestamp());
  if not exists(select 1 from public.performances_clients where id=after_approval and prime_montant=7
      and prime_beneficiaire_id=rep and user_id=rep) then
    raise exception 'La prime après approbation doit valoir 7 %% de la marge avant CET';
  end if;
  update public.performances_clients set statut_cloture='brouillon' where id=before_approval;
  update public.performances_clients set statut_cloture='confirme', marge=200, cloture_at=clock_timestamp() where id=before_approval;
  if exists(select 1 from public.performances_clients where etablissement_id in (client,refuse)
    and id<>after_approval and (prime_montant<>0 or prime_beneficiaire_id is not null)) then
    raise exception 'Une prime rétroactive ou refusée a été créée';
  end if;
  insert into public.objectifs_financiers_agence(period_code,objectif_ca,objectif_marge) values ('2098-01',1000,250)
    on conflict(period_code) do update set objectif_ca=excluded.objectif_ca,objectif_marge=excluded.objectif_marge;
  if not exists(select 1 from public.objectifs_financiers_agence where period_code='2098-01' and objectif_ca=1000 and objectif_marge=250) then
    raise exception 'Objectif agence absent';
  end if;
  perform public.save_crm_action_objectives(rep,'2098-01',1,2,3,4);
  perform public.save_crm_action_objectives(rep,'2098-01',5,4,3,2);
  if (select count(*) from public.objectifs_actions where user_id=rep and period_code='2098-01' and period_type='mois')<>4
    or not exists(select 1 from public.objectifs_actions where user_id=rep and period_code='2098-01'
      and period_type='mois' and action_type='visite' and objectif=5) then
    raise exception 'Les objectifs d’action ne sont pas remplacés atomiquement';
  end if;
  reset role;
end $$;
