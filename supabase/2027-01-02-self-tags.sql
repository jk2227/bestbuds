-- For databases set up before people could tag themselves and change tags later.
-- Existing tags get their post's date, so they don't turn up as new notifications.
begin;

alter table public.post_tags add column created_at timestamptz;
update public.post_tags t set created_at = p.created_at from public.posts p where p.id = t.post_id;
alter table public.post_tags
  alter column created_at set default now(),
  alter column created_at set not null;

revoke insert on public.post_tags from authenticated;
grant insert (post_id, user_id) on public.post_tags to authenticated;

alter policy "tag friends in your own posts" on public.post_tags
  with check (
    (user_id = (select auth.uid()) or user_id in (select public.my_friend_ids()))
    and exists (
      select 1 from public.posts p
       where p.id = post_id and p.author_id = (select auth.uid()) and p.wall_id is null
    )
  );

-- Changing who is tagged ----------------------------------------------------------
-- Leaves tags that stay alone, so nobody is told twice and people who are no longer
-- friends don't get in the way. Security invoker: the policies still apply.

create function public.set_post_tags(p_post uuid, p_tags uuid[])
returns void
language plpgsql security invoker set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.posts p where p.id = p_post and p.author_id = auth.uid()
  ) then
    raise exception 'You can only change tags on your own posts';
  end if;
  delete from public.post_tags t where t.post_id = p_post and t.user_id <> all (p_tags);
  insert into public.post_tags (post_id, user_id)
  select p_post, wanted.id from (select distinct unnest(p_tags) as id) wanted
   where not exists (
     select 1 from public.post_tags t where t.post_id = p_post and t.user_id = wanted.id);
end;
$$;

revoke all on function public.set_post_tags(uuid, uuid[]) from public, anon;
grant execute on function public.set_post_tags(uuid, uuid[]) to authenticated;

create or replace function public.list_notifications()
returns table (
  kind text, actor_id uuid, actor_name text, actor_avatar_url text, post_id uuid,
  post_kind text, post_author_name text, excerpt text, created_at timestamptz, unread boolean
)
language sql stable security invoker set search_path = ''
as $$
  with mentioned as (
    select m.comment_id from public.comment_mentions m where m.user_id = auth.uid()
  )
  select n.kind, a.id, a.name, a.avatar_url, n.post_id, np.kind,
         case when np.author_id <> n.actor then pa.name end, left(n.excerpt, 100), n.created_at,
         n.created_at > coalesce(
           (select r.seen_at from public.notification_reads r where r.user_id = auth.uid()),
           '-infinity')
    from (
      select 'request' as kind, f.requester_id as actor, null::uuid as post_id,
             null::text as excerpt, f.created_at
        from public.friendships f
       where f.addressee_id = auth.uid() and f.status = 'pending'
      union all
      select 'accepted', f.addressee_id, null, null, f.accepted_at
        from public.friendships f
       where f.requester_id = auth.uid() and f.status = 'accepted' and f.accepted_at is not null
      union all
      select 'poke', k.from_id, null, null, k.created_at
        from public.pokes k
       where k.to_id = auth.uid()
      union all
      select 'like', l.user_id, p.id, p.body, l.created_at
        from public.post_likes l join public.posts p on p.id = l.post_id
       where p.author_id = auth.uid() and l.user_id <> auth.uid()
      union all
      select 'comment', c.author_id, p.id, c.body, c.created_at
        from public.post_comments c join public.posts p on p.id = c.post_id
       where p.author_id = auth.uid() and c.author_id <> auth.uid()
         and not exists (select 1 from mentioned m where m.comment_id = c.id)
      union all
      select 'reply', c.author_id, p.id, c.body, c.created_at
        from public.post_comments c join public.posts p on p.id = c.post_id
       where p.author_id <> auth.uid() and c.author_id <> auth.uid()
         and p.wall_id is distinct from auth.uid()
         and not exists (select 1 from mentioned m where m.comment_id = c.id)
         and c.created_at > (
           select min(mine.created_at) from public.post_comments mine
            where mine.post_id = c.post_id and mine.author_id = auth.uid())
      union all
      select 'wall', p.author_id, p.id, p.body, p.created_at
        from public.posts p
       where p.wall_id = auth.uid()
      union all
      select 'wall_comment', c.author_id, p.id, c.body, c.created_at
        from public.post_comments c join public.posts p on p.id = c.post_id
       where p.wall_id = auth.uid() and c.author_id <> auth.uid()
         and not exists (select 1 from mentioned m where m.comment_id = c.id)
      union all
      select 'mention', c.author_id, c.post_id, c.body, c.created_at
        from mentioned m join public.post_comments c on c.id = m.comment_id
       where c.author_id <> auth.uid()
      union all
      select 'comment_like', l.user_id, c.post_id, c.body, l.created_at
        from public.comment_likes l join public.post_comments c on c.id = l.comment_id
       where c.author_id = auth.uid() and l.user_id <> auth.uid()
      union all
      select 'tag', p.author_id, p.id, p.body, t.created_at
        from public.post_tags t join public.posts p on p.id = t.post_id
       where t.user_id = auth.uid() and p.author_id <> auth.uid()
    ) n
    join public.profiles a on a.id = n.actor
    left join public.posts np on np.id = n.post_id
    left join public.profiles pa on pa.id = np.author_id
   order by n.created_at desc
   limit 50;
$$;

commit;
