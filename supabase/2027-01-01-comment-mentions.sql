-- For databases set up before comments could mention people. Also updates
-- list_notifications() to include mentions.
begin;

-- Mentions in comments ----------------------------------------------------------
-- Only people who can already see the post, so a mention never shows anyone
-- something new. label is the name as it was typed, to find it in the text later.

create table public.comment_mentions (
  comment_id uuid not null references public.post_comments (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  label text not null check (char_length(label) between 1 and 80),
  primary key (comment_id, user_id)
);

create index comment_mentions_user_idx on public.comment_mentions (user_id);

alter table public.comment_mentions enable row level security;

-- Who the caller can mention on a post: people who can see it and who the caller
-- knows, or who are already part of the conversation. Empty if the caller can't see
-- the post. "audience" must match the select policy on posts.
create function public.mentionable(p_post uuid)
returns table (id uuid, name text, avatar_url text)
language sql stable security definer set search_path = ''
as $$
  with post as (
    select p.id, p.author_id, p.wall_id from public.posts p where p.id = p_post
  ), audience as (
    select author_id as person from post
    union select wall_id from post where wall_id is not null
    union select t.user_id from public.post_tags t where t.post_id = p_post
    union
    select case when f.requester_id = coalesce(post.wall_id, post.author_id)
                then f.addressee_id else f.requester_id end
      from post join public.friendships f
        on f.status = 'accepted'
       and coalesce(post.wall_id, post.author_id) in (f.requester_id, f.addressee_id)
  )
  select pr.id, pr.name, pr.avatar_url
    from audience a join public.profiles pr on pr.id = a.person
   where auth.uid() in (select person from audience)
     and a.person <> auth.uid()
     and (
       a.person in (select public.my_friend_ids())
       or a.person in (select author_id from post union select wall_id from post)
       or a.person in (select c.author_id from public.post_comments c where c.post_id = p_post)
     )
   order by pr.name;
$$;

create policy "see mentions in visible comments" on public.comment_mentions
  for select to authenticated
  using (exists (select 1 from public.post_comments c where c.id = comment_id));

create policy "mention people in your own comments" on public.comment_mentions
  for insert to authenticated
  with check (exists (
    select 1 from public.post_comments c
     where c.id = comment_id and c.author_id = (select auth.uid())
       and user_id in (select m.id from public.mentionable(c.post_id) m)
  ));

-- Creates a comment and its mentions together. Security invoker: policies apply.
create function public.add_comment(p_post uuid, p_body text, p_mentions uuid[] default '{}')
returns uuid
language plpgsql security invoker set search_path = ''
as $$
declare
  new_id uuid;
begin
  if cardinality(p_mentions) > 10 then
    raise exception 'A comment can mention up to 10 people';
  end if;
  insert into public.post_comments (post_id, author_id, body)
  values (p_post, auth.uid(), btrim(p_body))
  returning id into new_id;
  insert into public.comment_mentions (comment_id, user_id, label)
  select new_id, p.id, p.name from public.profiles p where p.id = any (p_mentions);
  return new_id;
end;
$$;

revoke all on public.comment_mentions from public, anon, authenticated;
grant select on public.comment_mentions to authenticated;
grant insert (comment_id, user_id, label) on public.comment_mentions to authenticated;

revoke all on function public.mentionable(uuid), public.add_comment(uuid, text, uuid[])
  from public, anon;
grant execute on function public.mentionable(uuid), public.add_comment(uuid, text, uuid[])
  to authenticated;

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
