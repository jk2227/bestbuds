-- For databases set up before schema.sql included comment likes. Also updates
-- my_notifications() to include them.
begin;

-- Comment likes ---------------------------------------------------------------
-- Same rule as post likes: if you can see the comment, you can like it.

create table public.comment_likes (
  comment_id uuid not null references public.post_comments (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (comment_id, user_id)
);

create index comment_likes_user_idx on public.comment_likes (user_id);

alter table public.comment_likes enable row level security;

create policy "see likes on visible comments" on public.comment_likes
  for select to authenticated
  using (exists (select 1 from public.post_comments c where c.id = comment_id));

create policy "like visible comments as yourself" on public.comment_likes
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.post_comments c where c.id = comment_id)
  );

create policy "take back own comment likes" on public.comment_likes
  for delete to authenticated
  using (user_id = (select auth.uid()));

revoke all on public.comment_likes from public, anon, authenticated;
grant select, delete on public.comment_likes to authenticated;
grant insert (comment_id, user_id) on public.comment_likes to authenticated;

create or replace function public.my_notifications()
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
      select 'comment_like', l.user_id, p.id, p.kind, left(c.body, 100), l.created_at
        from public.comment_likes l
        join public.post_comments c on c.id = l.comment_id
        join public.posts p on p.id = c.post_id
       where c.author_id = auth.uid() and l.user_id <> auth.uid()
      union all
      select 'tag', p.author_id, p.id, p.kind, left(p.body, 100), p.created_at
        from public.post_tags t join public.posts p on p.id = t.post_id
       where t.user_id = auth.uid()
    ) n
    join public.profiles a on a.id = n.actor
   order by n.created_at desc
   limit 50;
$$;

commit;
