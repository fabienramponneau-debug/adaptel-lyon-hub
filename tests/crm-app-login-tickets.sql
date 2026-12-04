-- Uniquement dans une base de test après application de la migration ciblée.
begin;

insert into auth.users(id, email)
values ('c2770db4-5b11-4657-910e-c5d212569557', 'sso-fixture@example.test');

set local role service_role;

do $$
declare
  app_id constant uuid := '46360be3-0cc5-4092-a721-889c98e34cbf';
  crm_id constant uuid := 'c2770db4-5b11-4657-910e-c5d212569557';
  first_hash constant text := repeat('a', 64);
  expired_hash constant text := repeat('b', 64);
  inactive_hash constant text := repeat('c', 64);
begin
  if public.crm_app_issue_ticket(app_id, crm_id, first_hash) is not null then
    raise exception 'Émission sans liaison';
  end if;
  perform public.crm_app_set_access(app_id, crm_id, null, 'commercial', app_id);
  if not exists (select 1 from public.profiles where id = crm_id and actif and role = 'commercial') then
    raise exception 'Rôle CRM incorrect';
  end if;
  if public.crm_app_issue_ticket(app_id, crm_id, first_hash) is null then
    raise exception 'Émission impossible';
  end if;
  if public.crm_app_consume_ticket(first_hash, crm_id) is distinct from crm_id then
    raise exception 'Identité incorrecte';
  end if;
  if public.crm_app_consume_ticket(first_hash, crm_id) is not null then
    raise exception 'Réutilisation possible';
  end if;
  if not exists (
    select 1 from public.crm_app_login_tickets
    where ticket_hash = first_hash and expires_at - used_at between interval '58 seconds' and interval '60 seconds'
  ) then raise exception 'Expiration différente de 60 s'; end if;

  perform public.crm_app_issue_ticket(app_id, crm_id, expired_hash);
  update public.crm_app_login_tickets set expires_at = clock_timestamp() - interval '1 second'
    where ticket_hash = expired_hash;
  if public.crm_app_consume_ticket(expired_hash, crm_id) is not null then
    raise exception 'Ticket expiré accepté';
  end if;

  perform public.crm_app_issue_ticket(app_id, crm_id, inactive_hash);
  update public.profiles set actif = false where id = crm_id;
  if public.crm_app_consume_ticket(inactive_hash, crm_id) is not null
      or public.crm_app_issue_ticket(app_id, crm_id, repeat('d', 64)) is not null then
    raise exception 'Compte inactif accepté';
  end if;
  perform public.crm_app_set_access(app_id, null, crm_id, null, app_id);
  if exists (select 1 from public.crm_app_user_links where app_user_id = app_id)
      or exists (select 1 from public.crm_app_login_tickets where app_user_id = app_id) then
    raise exception 'Révocation incomplète';
  end if;
end;
$$;

rollback;
