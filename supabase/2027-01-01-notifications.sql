-- For databases set up before schema.sql included notifications.
begin;

-- Notifications ---------------------------------------------------------------
-- Worked out from the tables above instead of stored, so undoing something (an
-- unlike, a deleted comment) also removes its notification.

alter table public.friendships add column accepted_at timestamptz;

create function public.stamp_accepted_at()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.accepted_at := now();
  return new;
end;
$$;

create trigger friendships_accepted before update of status on public.friendships
  for each row when (old.status = 'pending' and new.status = 'accepted')
  execute function public.stamp_accepted_at();

-- Kept apart from profiles, which every signed-in user can read.
create table public.notification_reads (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  seen_at timestamptz not null
);

alter table public.notification_reads enable row level security;

create policy "see own read marker" on public.notification_reads
  for select to authenticated
  using (user_id = (select auth.uid()));

-- Security invoker: the policies above still decide what the caller can see.
create function public.my_notifications()
returns table (
  kind text, actor_id uuid, actor_name text, actor_avatar_url text,
  post_id uuid, post_kind text, excerpt text, created_at timestamptz, unread boolean
)
language sql stable security invoker set search_path = ''
as $$
  select n.kind, a.id, a.name, a.avatar_url, n.post_id, n.post_kind, n.excerpt, n.created_at,
         n.created_at > coalesce(
           (select r.seen_at from public.notification_reads r where r.user_id = auth.uid()),
           '-infinity')
    from (
      select 'request' as kind, f.requester_id as actor, null::uuid as post_id,
             null::text as post_kind, null::text as excerpt, f.created_at
        from public.friendships f
       where f.addressee_id = auth.uid() and f.status = 'pending'
      union all
      select 'accepted', f.addressee_id, null, null, null, f.accepted_at
        from public.friendships f
       where f.requester_id = auth.uid() and f.status = 'accepted' and f.accepted_at is not null
      union all
      select 'poke', k.from_id, null, null, null, k.created_at
        from public.pokes k
       where k.to_id = auth.uid()
      union all
      select 'like', l.user_id, p.id, p.kind, left(p.body, 100), l.created_at
        from public.post_likes l join public.posts p on p.id = l.post_id
       where p.author_id = auth.uid() and l.user_id <> auth.uid()
      union all
      select 'comment', c.author_id, p.id, p.kind, left(c.body, 100), c.created_at
        from public.post_comments c join public.posts p on p.id = c.post_id
       where p.author_id = auth.uid() and c.author_id <> auth.uid()
      union all
      select 'tag', p.author_id, p.id, p.kind, left(p.body, 100), p.created_at
        from public.post_tags t join public.posts p on p.id = t.post_id
       where t.user_id = auth.uid()
    ) n
    join public.profiles a on a.id = n.actor
   order by n.created_at desc
   limit 50;
$$;

-- Takes the newest notification the caller was shown, so one that arrives in the
-- meantime stays unread.
create function public.mark_notifications_seen(p_up_to timestamptz)
returns void
language sql security definer set search_path = ''
as $$
  insert into public.notification_reads (user_id, seen_at)
  select id, least(p_up_to, now()) from public.profiles where id = auth.uid()
  on conflict (user_id) do update
    set seen_at = greatest(public.notification_reads.seen_at, excluded.seen_at);
$$;

revoke all on public.notification_reads from public, anon, authenticated;
grant select on public.notification_reads to authenticated;

revoke all on function public.stamp_accepted_at() from public, anon, authenticated;
revoke all on function
  public.my_notifications(), public.mark_notifications_seen(timestamptz)
  from public, anon;
grant execute on function
  public.my_notifications(), public.mark_notifications_seen(timestamptz)
  to authenticated;

commit;
