-- Phase 1: structures CRM uniquement, aucune liaison initiale.
create table public.crm_app_user_links (
  app_user_id uuid primary key,
  crm_user_id uuid not null unique references public.profiles(id) on delete cascade,
  changed_by_app_user_id uuid not null,
  changed_at timestamptz not null default now()
);

create table public.crm_app_login_tickets (
  id uuid primary key default gen_random_uuid(),
  app_user_id uuid not null,
  crm_user_id uuid not null,
  ticket_hash text not null unique check (ticket_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null default (clock_timestamp() + interval '60 seconds'),
  used_at timestamptz
);

create index crm_app_login_tickets_app_idx on public.crm_app_login_tickets(app_user_id);
create index crm_app_login_tickets_expiry_idx on public.crm_app_login_tickets(expires_at);

create table public.crm_app_access_events (
  id bigint generated always as identity primary key,
  event text not null check (event in ('linked', 'revoked', 'ticket_created', 'ticket_consumed')),
  app_user_id uuid not null,
  crm_user_id uuid not null,
  actor_app_user_id uuid,
  ticket_id uuid,
  occurred_at timestamptz not null default clock_timestamp()
);

alter table public.crm_app_user_links enable row level security;
alter table public.crm_app_login_tickets enable row level security;
alter table public.crm_app_access_events enable row level security;
revoke all on public.crm_app_user_links, public.crm_app_login_tickets, public.crm_app_access_events
  from public, anon, authenticated;
grant select, insert, update, delete on public.crm_app_user_links, public.crm_app_login_tickets to service_role;
grant select, insert on public.crm_app_access_events to service_role;

create function public.crm_app_set_access(
  p_app_user_id uuid, p_crm_user_id uuid, p_previous_crm_id uuid, p_role public.user_role, p_actor uuid
) returns void language plpgsql security invoker set search_path = '' as $$
declare
  previous_id uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_app_user_id::text, 74224));
  select crm_user_id into previous_id from public.crm_app_user_links where app_user_id = p_app_user_id;
  if previous_id is distinct from p_previous_crm_id then
    raise unique_violation using message = 'La liaison a changé. Rechargez la liste.';
  end if;

  if p_crm_user_id is null then
    if previous_id is null then return; end if;
    delete from public.crm_app_user_links where app_user_id = p_app_user_id;
    update public.profiles set actif = false where id = previous_id;
    insert into public.crm_app_access_events(event, app_user_id, crm_user_id, actor_app_user_id)
      values ('revoked', p_app_user_id, previous_id, p_actor);
  else
    -- Un changement d'identité exige une révocation explicite préalable.
    if previous_id is not null and previous_id <> p_crm_user_id then
      raise unique_violation using message = 'Révoquez la liaison existante avant de changer de compte.';
    end if;
    insert into public.crm_app_user_links(app_user_id, crm_user_id, changed_by_app_user_id)
      values (p_app_user_id, p_crm_user_id, p_actor)
      on conflict (app_user_id) do update set changed_by_app_user_id = excluded.changed_by_app_user_id,
        changed_at = clock_timestamp();
    update public.profiles set role = p_role, actif = true where id = p_crm_user_id;
    insert into public.crm_app_access_events(event, app_user_id, crm_user_id, actor_app_user_id)
      values ('linked', p_app_user_id, p_crm_user_id, p_actor);
  end if;
  delete from public.crm_app_login_tickets where app_user_id = p_app_user_id;
end;
$$;

create function public.crm_app_issue_ticket(p_app_user_id uuid, p_expected_crm_id uuid, p_hash text)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare ticket public.crm_app_login_tickets%rowtype;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_app_user_id::text, 74224));
  delete from public.crm_app_login_tickets where app_user_id = p_app_user_id and expires_at <= clock_timestamp();
  insert into public.crm_app_login_tickets(app_user_id, crm_user_id, ticket_hash)
    select l.app_user_id, l.crm_user_id, p_hash from public.crm_app_user_links l
    join public.profiles p on p.id = l.crm_user_id
    where l.app_user_id = p_app_user_id and l.crm_user_id = p_expected_crm_id and p.actif
    returning * into ticket;
  if not found then return null; end if;
  insert into public.crm_app_access_events(event, app_user_id, crm_user_id, ticket_id)
    values ('ticket_created', ticket.app_user_id, ticket.crm_user_id, ticket.id);
  return ticket.id;
end;
$$;

create function public.crm_app_consume_ticket(p_hash text, p_expected_crm_id uuid)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  candidate_app_id uuid;
  ticket public.crm_app_login_tickets%rowtype;
begin
  select app_user_id into candidate_app_id from public.crm_app_login_tickets where ticket_hash = p_hash;
  if not found then return null; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(candidate_app_id::text, 74224));

  update public.crm_app_login_tickets t set used_at = clock_timestamp()
    from public.crm_app_user_links l, public.profiles p
    where t.ticket_hash = p_hash and t.crm_user_id = p_expected_crm_id and t.used_at is null
      and t.expires_at > clock_timestamp()
      and l.app_user_id = t.app_user_id and l.crm_user_id = t.crm_user_id
      and p.id = t.crm_user_id and p.actif
    returning t.* into ticket;
  if not found then return null; end if;
  insert into public.crm_app_access_events(event, app_user_id, crm_user_id, ticket_id)
    values ('ticket_consumed', ticket.app_user_id, ticket.crm_user_id, ticket.id);
  return ticket.crm_user_id;
end;
$$;

revoke execute on function public.crm_app_set_access(uuid, uuid, uuid, public.user_role, uuid),
  public.crm_app_issue_ticket(uuid, uuid, text), public.crm_app_consume_ticket(text, uuid)
  from public, anon, authenticated;
grant execute on function public.crm_app_set_access(uuid, uuid, uuid, public.user_role, uuid),
  public.crm_app_issue_ticket(uuid, uuid, text), public.crm_app_consume_ticket(text, uuid) to service_role;
