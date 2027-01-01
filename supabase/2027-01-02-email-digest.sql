-- For databases set up before the email digest. Afterwards, add the hash of
-- CRON_SECRET: see "Email digest" in the README.
begin;

-- Email digest --------------------------------------------------------------------
-- At most one email a day about unread notifications. api/digest.js sends them and
-- is the only thing that can read email addresses, through digest_pending() and a
-- key whose hash is in digest_key. Only people with a bestbuds profile are included.

create table public.digest_settings (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  enabled boolean not null default true,
  token uuid not null unique default gen_random_uuid(), -- for unsubscribe links
  last_sent_at timestamptz
);

create table public.digest_key (
  only_row boolean primary key default true check (only_row),
  key_hash text not null
);

alter table public.digest_settings enable row level security;
alter table public.digest_key enable row level security; -- and no policies: nobody reads it

create policy "see own digest setting" on public.digest_settings
  for select to authenticated using (user_id = (select auth.uid()));

create policy "add own digest setting" on public.digest_settings
  for insert to authenticated with check (user_id = (select auth.uid()));

create policy "change own digest setting" on public.digest_settings
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create function public.check_digest_key(p_key text)
returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.digest_key
     where key_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex')
  ) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
end;
$$;

-- Everyone due a digest, with what they missed. list_notifications() normally leans
-- on row level security, which doesn't apply in here, so the two rules it relies on
-- are repeated: the person can still see the post, and is still friends with a poker.
create function public.digest_pending(p_key text)
returns table (user_id uuid, email text, name text, token uuid, up_to timestamptz, items jsonb)
language plpgsql security definer set search_path = ''
as $$
declare
  claims text := current_setting('request.jwt.claims', true);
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
    perform set_config('request.jwt.claims', json_build_object('sub', person.user_id)::text, true);
    select jsonb_agg(jsonb_build_object(
             'kind', n.kind, 'actor_name', n.actor_name, 'post_id', n.post_id,
             'post_kind', n.post_kind, 'post_author_name', n.post_author_name)
             order by n.created_at desc)
      into items
      from public.list_notifications() n
     where n.unread and n.created_at > person.since
       and (n.kind <> 'poke' or n.actor_id in (select public.my_friend_ids()))
       and (n.post_id is null or exists (
         select 1 from public.posts p
          where p.id = n.post_id
            and (
              person.user_id in (p.author_id, p.wall_id)
              or coalesce(p.wall_id, p.author_id) in (select public.my_friend_ids())
              or p.id in (select public.my_tagged_post_ids())
            )));
    if items is not null then
      user_id := person.user_id;
      email := person.email;
      name := person.name;
      token := person.token;
      up_to := now();
      return next;
    end if;
  end loop;
  perform set_config('request.jwt.claims', coalesce(claims, ''), true);
end;
$$;

create function public.digest_sent(p_key text, p_user uuid, p_up_to timestamptz)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.check_digest_key(p_key);
  update public.digest_settings set last_sent_at = p_up_to where user_id = p_user;
end;
$$;

-- From the link in an email, so it works without signing in.
create function public.digest_unsubscribe(p_token uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  update public.digest_settings set enabled = false where token = p_token;
  return found;
end;
$$;

revoke all on public.digest_settings, public.digest_key from public, anon, authenticated;
grant select (user_id, enabled), insert (user_id, enabled), update (user_id, enabled)
  on public.digest_settings to authenticated;

revoke all on function
  public.check_digest_key(text), public.digest_pending(text),
  public.digest_sent(text, uuid, timestamptz), public.digest_unsubscribe(uuid)
  from public, anon, authenticated;
grant execute on function
  public.digest_pending(text), public.digest_sent(text, uuid, timestamptz),
  public.digest_unsubscribe(uuid)
  to anon;

commit;
