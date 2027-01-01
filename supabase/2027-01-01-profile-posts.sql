-- For databases set up before schema.sql included posts on someone's profile. Also
-- updates list_notifications() to include them.
begin;

-- Posts on someone's profile --------------------------------------------------
-- wall_id is whose profile a post was left on, or null for an ordinary post.
-- The profile owner's friends see it, not the writer's: it's the owner's page.

alter table public.posts add column wall_id uuid
  references public.profiles (id) on delete cascade
  constraint posts_wall_check check (wall_id <> author_id);

create index posts_wall_idx on public.posts (wall_id, created_at desc);

alter policy "see own, friends' and tagged posts" on public.posts
  using (
    author_id = (select auth.uid())
    or wall_id = (select auth.uid())
    or coalesce(wall_id, author_id) in (select public.my_friend_ids())
    or id in (select public.my_tagged_post_ids())
  );

alter policy "post as yourself with your own photos" on public.posts
  with check (
    author_id = (select auth.uid())
    and (wall_id is null or wall_id in (select public.my_friend_ids()))
    and not exists (
      select 1 from unnest(photos) as photo
       where split_part(photo, '/', 1) <> (select auth.uid())::text
    )
  );

alter policy "delete own posts" on public.posts
  using ((select auth.uid()) in (author_id, wall_id));

-- No tags on these, which would show them beyond the profile owner's friends.
alter policy "tag friends in your own posts" on public.post_tags
  with check (
    user_id in (select public.my_friend_ids())
    and exists (
      select 1 from public.posts p
       where p.id = post_id and p.author_id = (select auth.uid()) and p.wall_id is null
    )
  );

alter policy "commenter or post author deletes a comment" on public.post_comments
  using (
    author_id = (select auth.uid())
    or exists (
      select 1 from public.posts p
       where p.id = post_id and (select auth.uid()) in (p.author_id, p.wall_id)
    )
  );

grant insert (wall_id) on public.posts to authenticated;

create or replace function public.list_notifications()
returns table (
  kind text, actor_id uuid, actor_name text, actor_avatar_url text, post_id uuid,
  post_kind text, post_author_name text, excerpt text, created_at timestamptz, unread boolean
)
language sql stable security invoker set search_path = ''
as $$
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
      union all
      select 'reply', c.author_id, p.id, c.body, c.created_at
        from public.post_comments c join public.posts p on p.id = c.post_id
       where p.author_id <> auth.uid() and c.author_id <> auth.uid()
         and p.wall_id is distinct from auth.uid()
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
      union all
      select 'comment_like', l.user_id, c.post_id, c.body, l.created_at
        from public.comment_likes l join public.post_comments c on c.id = l.comment_id
       where c.author_id = auth.uid() and l.user_id <> auth.uid()
      union all
      select 'tag', p.author_id, p.id, p.body, p.created_at
        from public.post_tags t join public.posts p on p.id = t.post_id
       where t.user_id = auth.uid()
    ) n
    join public.profiles a on a.id = n.actor
    left join public.posts np on np.id = n.post_id
    left join public.profiles pa on pa.id = np.author_id
   order by n.created_at desc
   limit 50;
$$;

commit;
