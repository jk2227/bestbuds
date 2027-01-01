-- For databases set up before push notifications. digest_pending() does the same as
-- before, sharing its rules with push_pending().
begin;

-- What one person hasn't seen since a moment, newest first, or null. Only for the
-- functions below. list_notifications() normally leans on row level security, which
-- doesn't apply in here, so the two rules it relies on are repeated: the person can
-- still see the post, and is still friends with a poker.
create function public.unseen_since(p_user uuid, p_since timestamptz)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  claims text := current_setting('request.jwt.claims', true);
  items jsonb;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user)::text, true);
  select jsonb_agg(jsonb_build_object(
           'kind', n.kind, 'actor_id', n.actor_id, 'actor_name', n.actor_name,
           'post_id', n.post_id, 'post_kind', n.post_kind,
           'post_author_name', n.post_author_name, 'created_at', n.created_at)
           order by n.created_at desc)
    into items
    from public.list_notifications() n
   where n.unread and n.created_at > p_since
     and (n.kind <> 'poke' or n.actor_id in (select public.my_friend_ids()))
     and (n.post_id is null or exists (
       select 1 from public.posts p
        where p.id = n.post_id
          and (
            p_user in (p.author_id, p.wall_id)
            or coalesce(p.wall_id, p.author_id) in (select public.my_friend_ids())
            or p.id in (select public.my_tagged_post_ids())
          )));
  perform set_config('request.jwt.claims', coalesce(claims, ''), true);
  return items;
end;
$$;

create or replace function public.digest_pending(p_key text)
returns table (user_id uuid, email text, name text, token uuid, up_to timestamptz, items jsonb)
language plpgsql security definer set search_path = ''
as $$
declare
  person record;
begin
  perform public.check_digest_key(p_key);
  insert into public.digest_settings (user_id) select p.id from public.profiles p
  on conflict do nothing;

  for person in
    select s.user_id, u.email::text as email, p.name, s.token,
           greatest(s.last_sent_at, now() - interval '7 days') as since
      from public.digest_settings s
      join public.profiles p on p.id = s.user_id
      join auth.users u on u.id = s.user_id
     where s.enabled and u.email is not null and u.email_confirmed_at is not null
       and (s.last_sent_at is null or s.last_sent_at < now() - interval '20 hours')
  loop
    items := public.unseen_since(person.user_id, person.since);
    if items is not null then
      user_id := person.user_id;
      email := person.email;
      name := person.name;
      token := person.token;
      up_to := now();
      return next;
    end if;
  end loop;
end;
$$;

-- Push notifications --------------------------------------------------------------
-- One row per device that turned them on. api/push.js sends them, using the same key
-- as the digest. push_state remembers how far each person has been told.

create table public.push_subscriptions (
  endpoint text primary key check (endpoint like 'https://%' and char_length(endpoint) <= 1000),
  user_id uuid not null references public.profiles (id) on delete cascade,
  p256dh text not null check (char_length(p256dh) <= 200),
  auth text not null check (char_length(auth) <= 100),
  created_at timestamptz not null default now()
);

create index push_subscriptions_user_idx on public.push_subscriptions (user_id, created_at desc);

create table public.push_state (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  pushed_at timestamptz not null default now()
);

alter table public.push_subscriptions enable row level security;
alter table public.push_state enable row level security; -- and no policies: internal

create policy "see own devices" on public.push_subscriptions
  for select to authenticated using (user_id = (select auth.uid()));

create policy "remove own devices" on public.push_subscriptions
  for delete to authenticated using (user_id = (select auth.uid()));

-- Security definer because a shared device moves to whoever signed in last.
create function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Not signed in';
  end if;
  -- Turning notifications on starts from now, not with a pile of old ones.
  if not exists (select 1 from public.push_subscriptions s where s.user_id = uid) then
    insert into public.push_state (user_id) values (uid)
    on conflict (user_id) do update set pushed_at = now();
  end if;
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth)
  values (p_endpoint, uid, p_p256dh, p_auth)
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth;
  delete from public.push_subscriptions where endpoint in (
    select s.endpoint from public.push_subscriptions s
     where s.user_id = uid order by s.created_at desc offset 10);
end;
$$;

-- Everything to send right now. Each notification is handed out once: the rows are
-- locked while being read, and skipped by anyone else asking at the same time.
create function public.push_pending(p_key text)
returns table (items jsonb, devices jsonb)
language plpgsql security definer set search_path = ''
as $$
declare
  person record;
begin
  perform public.check_digest_key(p_key);
  for person in
    select s.user_id, s.pushed_at from public.push_state s
     where exists (select 1 from public.push_subscriptions d where d.user_id = s.user_id)
       for update skip locked
  loop
    items := public.unseen_since(person.user_id, person.pushed_at);
    if items is not null then
      update public.push_state s set pushed_at = (items -> 0 ->> 'created_at')::timestamptz
       where s.user_id = person.user_id;
      select jsonb_agg(jsonb_build_object(
               'endpoint', d.endpoint, 'keys', jsonb_build_object('p256dh', d.p256dh, 'auth', d.auth)))
        into devices
        from public.push_subscriptions d where d.user_id = person.user_id;
      return next;
    end if;
  end loop;
end;
$$;

-- For devices the push service says are gone.
create function public.push_forget(p_key text, p_endpoint text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.check_digest_key(p_key);
  delete from public.push_subscriptions where endpoint = p_endpoint;
end;
$$;

revoke all on public.push_subscriptions, public.push_state from public, anon, authenticated;
grant select, delete on public.push_subscriptions to authenticated;

revoke all on function
  public.unseen_since(uuid, timestamptz), public.save_push_subscription(text, text, text),
  public.push_pending(text), public.push_forget(text, text)
  from public, anon, authenticated;
grant execute on function public.save_push_subscription(text, text, text) to authenticated;
grant execute on function public.push_pending(text), public.push_forget(text, text) to anon;

commit;
