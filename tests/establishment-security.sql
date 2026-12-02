-- Recette sur le schéma CRM, dans une transaction qui doit être annulée.
do $$
declare
  direction uuid;
  commercial uuid;
  inactive uuid := gen_random_uuid();
  own uuid := gen_random_uuid();
  other uuid := gen_random_uuid();
  shared uuid := gen_random_uuid();
  disposable uuid := gen_random_uuid();
  former uuid := gen_random_uuid();
  new_client uuid := gen_random_uuid();
  contact uuid := gen_random_uuid();
  competitor uuid := gen_random_uuid();
  rows_affected integer;
begin
  select id into strict direction from public.profiles where actif and role='admin' order by id limit 1;
  select id into strict commercial from public.profiles where actif and role='commercial' order by id limit 1;
  perform set_config('request.jwt.claim.sub', direction::text, true);
  insert into public.establishments(id,nom,statut,commercial_id) values
    (own,'Recette sécurité – portefeuille','prospect',commercial),
    (other,'Recette sécurité – direction','prospect',direction),
    (shared,'Recette sécurité – fiche partagée','prospect',null),
    (disposable,'Recette sécurité – prospect simple','prospect',commercial),
    (former,'Recette sécurité – ancien client','ancien_client',commercial),
    (new_client,'Recette sécurité – apport','prospect',commercial);
  insert into public.contacts(id,etablissement_id,nom,prenom) values(contact,other,'Recette','Contact');
  insert into public.competitors_history(id,etablissement_id,concurrent_nom) values(competitor,other,'Recette');
  insert into auth.users(id,raw_user_meta_data)
    values(inactive,'{"nom":"Recette","prenom":"Inactive","role":"admin"}');
  if not exists(select 1 from public.profiles where id=inactive and role='commercial' and not actif) then
    raise exception 'Un nouveau compte peut choisir un rôle administratif';
  end if;

  perform set_config('request.jwt.claim.sub', inactive::text, true);
  set local role authenticated;
  if exists(select 1 from public.establishments where id=own) then
    raise exception 'Compte inactif autorisé à lire le portefeuille';
  end if;
  perform set_config('request.jwt.claim.sub', commercial::text, true);
  update public.establishments set commentaire='recette' where id=own;
  get diagnostics rows_affected=row_count;
  if rows_affected<>1 then raise exception 'Modification de sa fiche refusée'; end if;
  update public.establishments set commentaire='recette' where id=other;
  if found then raise exception 'Modification du portefeuille tiers autorisée'; end if;
  delete from public.establishments where id=other;
  if found then raise exception 'Suppression du portefeuille tiers autorisée'; end if;
  delete from public.establishments where id=disposable;
  if not found then raise exception 'Suppression de son prospect simple refusée'; end if;
  update public.establishments set commentaire='recette partagée' where id=shared;
  if not found then raise exception 'Édition d’une fiche partagée refusée'; end if;
  update public.establishments set commercial_id=commercial where id=shared;
  if not found then raise exception 'Ajout d’une fiche libre au portefeuille refusé'; end if;
  update public.contacts set nom='recette' where id=contact;
  if found then raise exception 'Modification du contact tiers autorisée'; end if;
  delete from public.competitors_history where id=competitor;
  if found then raise exception 'Suppression d’un historique tiers autorisée'; end if;
  begin
    update public.establishments set commercial_id=direction where id=own;
    raise exception 'Réattribution commerciale autorisée';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.establishments set client_triggered_by=commercial where id=own;
    raise exception 'Auto-attribution de prime autorisée';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.convert_crm_establishment(own,'apporte');
    raise exception 'Auto-validation de prime autorisée';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.establishments set statut='client' where id=own;
    raise exception 'Conversion hors procédure autorisée';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.convert_crm_establishment(other,'historique');
    raise exception 'Conversion d’une fiche tierce autorisée';
  exception when insufficient_privilege then null;
  end;
  if (select beneficiary_id is not null from public.convert_crm_establishment(own,'historique')) then
    raise exception 'Prime créée pour un client historique';
  end if;
  if not exists(select 1 from public.establishments where id=own and statut='client'
    and client_triggered_at is not null and converted_by=commercial and client_triggered_by is null) then
    raise exception 'Conversion historique non tracée';
  end if;
  reset role;

  perform set_config('request.jwt.claim.sub', direction::text, true);
  set local role authenticated;
  update public.establishments set commercial_id=commercial where id=other;
  if not found then raise exception 'Attribution direction refusée'; end if;
  delete from public.establishments where id=other;
  if not found then raise exception 'Suppression direction refusée'; end if;
  begin
    perform public.convert_crm_establishment(former,'apporte');
    raise exception 'Ancien client validé sans preuve';
  exception when raise_exception then
    if sqlerrm not like 'Vérifiez les douze mois%' then raise; end if;
  end;
  if (select beneficiary_id from public.convert_crm_establishment(new_client,'apporte')) is distinct from commercial then
    raise exception 'Le bénéficiaire approuvé diffère du commercial';
  end if;
  reset role;
  insert into public.previsions_clients(user_id,etablissement_id,period_code,chiffre_affaires_estime_planning,planning_synced_at)
    values(commercial,former,to_char(now(),'YYYY-MM'),10,now());
  set local role authenticated;
  begin
    update public.previsions_clients set chiffre_affaires_estime_planning=0 where etablissement_id=former;
    raise exception 'Un planning importé peut être modifié directement';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.previsions_clients where etablissement_id=former;
    raise exception 'Un planning importé peut être supprimé directement';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.convert_crm_establishment(former,'apporte','Recette – historique Agence vérifié.');
    raise exception 'Planification récente ignorée';
  exception when raise_exception then
    if sqlerrm not like 'Un CA ou une estimation%' then raise; end if;
  end;
  reset role;
  delete from public.previsions_clients where etablissement_id=former;
  insert into public.performances_clients(user_id,etablissement_id,period_code,chiffre_affaires,marge,statut_cloture)
    values(commercial,former,to_char(now(),'YYYY-MM'),100,10,'confirme');
  set local role authenticated;
  begin
    perform public.convert_crm_establishment(former,'apporte','Recette – historique Agence vérifié.');
    raise exception 'CA récent ignoré';
  exception when raise_exception then
    if sqlerrm not like 'Un CA ou une estimation%' then raise; end if;
  end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  delete from public.performances_clients where etablissement_id=former;
  perform set_config('request.jwt.claim.sub', direction::text, true);
  set local role authenticated;
  if (select beneficiary_id from public.convert_crm_establishment(former,'apporte','Recette – historique Agence vérifié.')) is distinct from commercial then
    raise exception 'Redéclenchement documenté refusé';
  end if;
  reset role;

  perform set_config('request.jwt.claim.sub', '', true);
  set local role service_role;
  update public.establishments set agency_client_id=gen_random_uuid()::text, erp_client_code='SEC-RECETTE'
    where id=new_client;
  if not found then raise exception 'Le pont Edge ne peut plus rapprocher'; end if;
  begin
    update public.establishments set client_triggered_by=direction where id=new_client;
    raise exception 'Le pont Edge peut changer le bénéficiaire';
  exception when insufficient_privilege then null;
  end;
  reset role;
end $$;
