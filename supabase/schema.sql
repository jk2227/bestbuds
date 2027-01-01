-- bestbuds schema. Run once in the Supabase SQL editor.
--
-- It is one transaction and never uses "if not exists", so if a name is already
-- taken in the project it fails without changing anything.
--
-- Who can see what (enforced here, not in the client):
--   profiles     any signed-in user
--   friendships, pokes  the two people involved (friends also see your friend list)
--   posts, statuses  the author, the author's friends, and anyone tagged
--   photos, likes and comments   whoever can see the post they are on
--
-- There is deliberately no trigger on auth.users: if the project is shared with
-- another app, that app's users don't get a profile here until they sign in here.

begin;

-- Tables ---------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  avatar_url text,
  created_at timestamptz not null default now()
);

create table public.friendships (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references public.profiles (id) on delete cascade,
  addressee_id uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  check (requester_id <> addressee_id)
);

-- One row per pair of people, whichever of them asked first.
create unique index friendships_pair_key on public.friendships
  (least(requester_id, addressee_id), greatest(requester_id, addressee_id));
create index friendships_requester_idx on public.friendships (requester_id);
create index friendships_addressee_idx on public.friendships (addressee_id);

create table public.posts (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles (id) on delete cascade,
  body text not null default '' check (char_length(body) <= 5000),
  -- Object paths in the post-photos bucket: "<author id>/<random>.jpg"
  photos text[] not null default '{}' check (cardinality(photos) <= 10),
  created_at timestamptz not null default now(),
  check (btrim(body) <> '' or cardinality(photos) > 0)
);

create index posts_created_idx on public.posts (created_at desc);
create index posts_author_idx on public.posts (author_id, created_at desc);
create index posts_photos_idx on public.posts using gin (photos);

create table public.post_tags (
  post_id uuid not null references public.posts (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  primary key (post_id, user_id)
);

create index post_tags_user_idx on public.post_tags (user_id);

-- Helpers --------------------------------------------------------------------
-- Security definer so policies can use them without recursing into each other.
-- Both only ever answer for the caller.

create function public.my_friend_ids()
returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select case when requester_id = auth.uid() then addressee_id else requester_id end
    from public.friendships
   where status = 'accepted'
     and auth.uid() in (requester_id, addressee_id);
$$;

create function public.my_tagged_post_ids()
returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select post_id from public.post_tags where user_id = auth.uid();
$$;

-- Creates the caller's profile from their Google account on first sign-in.
create function public.ensure_profile()
returns public.profiles
language plpgsql security definer set search_path = ''
as $$
declare
  result public.profiles;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;

  insert into public.profiles (id, name, avatar_url)
  select u.id,
         left(coalesce(nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''), 'New member'), 80),
         case when u.raw_user_meta_data ->> 'avatar_url' like 'https://lh3.googleusercontent.com/%'
              then u.raw_user_meta_data ->> 'avatar_url' end
    from auth.users u
   where u.id = auth.uid()
  on conflict (id) do nothing;

  select * into result from public.profiles where id = auth.uid();
  return result;
end;
$$;

-- Creates a post and its tags together, so a rejected tag leaves no post behind.
-- Security invoker: the policies below still apply.
create function public.create_post(p_body text, p_photos text[], p_tags uuid[])
returns uuid
language plpgsql security invoker set search_path = ''
as $$
declare
  new_id uuid;
begin
  insert into public.posts (author_id, body, photos)
  values (auth.uid(), btrim(coalesce(p_body, '')), coalesce(p_photos, '{}'))
  returning id into new_id;

  insert into public.post_tags (post_id, user_id)
  select new_id, t from (select distinct unnest(coalesce(p_tags, '{}')) as t) tags;

  return new_id;
end;
$$;

-- Row level security ---------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.friendships enable row level security;
alter table public.posts enable row level security;
alter table public.post_tags enable row level security;

create policy "signed-in users see profiles" on public.profiles
  for select to authenticated using (true);

-- Deletes the bestbuds account only. The auth.users login stays, because other apps
-- in the project may use it and deleting it would cascade into their data.
create policy "delete own profile" on public.profiles
  for delete to authenticated
  using (id = (select auth.uid()));

create policy "see own friendships" on public.friendships
  for select to authenticated
  using ((select auth.uid()) in (requester_id, addressee_id));

create policy "send friend requests" on public.friendships
  for insert to authenticated
  with check (requester_id = (select auth.uid()) and status = 'pending');

create policy "accept requests sent to you" on public.friendships
  for update to authenticated
  using (addressee_id = (select auth.uid()))
  with check (addressee_id = (select auth.uid()) and status = 'accepted');

create policy "cancel, decline or unfriend" on public.friendships
  for delete to authenticated
  using ((select auth.uid()) in (requester_id, addressee_id));

create policy "see own, friends' and tagged posts" on public.posts
  for select to authenticated
  using (
    author_id = (select auth.uid())
    or author_id in (select public.my_friend_ids())
    or id in (select public.my_tagged_post_ids())
  );

-- The photo check stops someone "posting" another person's photo path to gain
-- access to it through the storage policy.
create policy "post as yourself with your own photos" on public.posts
  for insert to authenticated
  with check (
    author_id = (select auth.uid())
    and not exists (
      select 1 from unnest(photos) as photo
       where split_part(photo, '/', 1) <> (select auth.uid())::text
    )
  );

create policy "delete own posts" on public.posts
  for delete to authenticated
  using (author_id = (select auth.uid()));

-- The subquery on posts is itself filtered by the posts policy.
create policy "see tags on visible posts" on public.post_tags
  for select to authenticated
  using (exists (select 1 from public.posts p where p.id = post_id));

create policy "tag friends in your own posts" on public.post_tags
  for insert to authenticated
  with check (
    user_id in (select public.my_friend_ids())
    and exists (
      select 1 from public.posts p
       where p.id = post_id and p.author_id = (select auth.uid())
    )
  );

create policy "author or tagged person removes a tag" on public.post_tags
  for delete to authenticated
  using (
    user_id = (select auth.uid())
    or exists (
      select 1 from public.posts p
       where p.id = post_id and p.author_id = (select auth.uid())
    )
  );

-- Grants: only the operations the app uses -----------------------------------

revoke all on public.profiles, public.friendships, public.posts, public.post_tags
  from public, anon, authenticated;

grant select, delete on public.profiles to authenticated;
grant select, delete on public.friendships to authenticated;
grant insert (requester_id, addressee_id) on public.friendships to authenticated;
grant update (status) on public.friendships to authenticated;
grant select, delete on public.posts to authenticated;
grant insert (author_id, body, photos) on public.posts to authenticated;
grant select, insert, delete on public.post_tags to authenticated;

revoke all on function
  public.my_friend_ids(), public.my_tagged_post_ids(), public.ensure_profile(),
  public.create_post(text, text[], uuid[])
  from public, anon;
grant execute on function
  public.my_friend_ids(), public.my_tagged_post_ids(), public.ensure_profile(),
  public.create_post(text, text[], uuid[])
  to authenticated;

-- Likes and comments ----------------------------------------------------------
-- Anyone who can see a post can see, like and comment on it. The subqueries on
-- posts are filtered by the posts policy, so they mean "a post I can see".

create table public.post_likes (
  post_id uuid not null references public.posts (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

create index post_likes_user_idx on public.post_likes (user_id);

create table public.post_comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts (id) on delete cascade,
  author_id uuid not null references public.profiles (id) on delete cascade,
  body text not null check (btrim(body) <> '' and char_length(body) <= 1000),
  created_at timestamptz not null default now()
);

create index post_comments_post_idx on public.post_comments (post_id, created_at);
create index post_comments_author_idx on public.post_comments (author_id);

alter table public.post_likes enable row level security;
alter table public.post_comments enable row level security;

create policy "see likes on visible posts" on public.post_likes
  for select to authenticated
  using (exists (select 1 from public.posts p where p.id = post_id));

create policy "like visible posts as yourself" on public.post_likes
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.posts p where p.id = post_id)
  );

create policy "take back own likes" on public.post_likes
  for delete to authenticated
  using (user_id = (select auth.uid()));

create policy "see comments on visible posts" on public.post_comments
  for select to authenticated
  using (exists (select 1 from public.posts p where p.id = post_id));

create policy "comment on visible posts as yourself" on public.post_comments
  for insert to authenticated
  with check (
    author_id = (select auth.uid())
    and exists (select 1 from public.posts p where p.id = post_id)
  );

create policy "commenter or post author deletes a comment" on public.post_comments
  for delete to authenticated
  using (
    author_id = (select auth.uid())
    or exists (
      select 1 from public.posts p
       where p.id = post_id and p.author_id = (select auth.uid())
    )
  );

revoke all on public.post_likes, public.post_comments from public, anon, authenticated;
grant select, delete on public.post_likes, public.post_comments to authenticated;
grant insert (post_id, user_id) on public.post_likes to authenticated;
grant insert (post_id, author_id, body) on public.post_comments to authenticated;

-- Statuses --------------------------------------------------------------------
-- A status is a post, so it shows in feeds and can be liked and commented on.
-- The profile points at the current one; clearing it leaves the post in place.

alter table public.posts add column kind text not null default 'post'
  check (kind in ('post', 'status'));
alter table public.profiles add column status_post_id uuid
  references public.posts (id) on delete set null;

create index profiles_status_idx on public.profiles (status_post_id);

-- Security definer because clients can't write kind or status_post_id directly.
create function public.set_status(p_body text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  status text := btrim(coalesce(p_body, ''));
  new_id uuid;
begin
  if uid is null then
    raise exception 'Not signed in';
  end if;
  if char_length(status) > 200 then
    raise exception 'A status can be up to 200 characters';
  end if;
  if status <> '' then
    insert into public.posts (author_id, body, kind)
    values (uid, status, 'status')
    returning id into new_id;
  end if;
  update public.profiles set status_post_id = new_id where id = uid;
end;
$$;

-- Pokes -----------------------------------------------------------------------
-- One unanswered poke per direction, which also keeps anyone from spamming.

create table public.pokes (
  from_id uuid not null references public.profiles (id) on delete cascade,
  to_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (from_id, to_id)
);

create index pokes_to_idx on public.pokes (to_id);

alter table public.pokes enable row level security;

create policy "see pokes you sent or got from friends" on public.pokes
  for select to authenticated
  using (
    from_id = (select auth.uid())
    or (to_id = (select auth.uid()) and from_id in (select public.my_friend_ids()))
  );

create policy "poke friends" on public.pokes
  for insert to authenticated
  with check (
    from_id = (select auth.uid())
    and to_id in (select public.my_friend_ids())
  );

create policy "dismiss pokes you got" on public.pokes
  for delete to authenticated
  using (to_id = (select auth.uid()));

-- Pokes someone and, if they had poked first, answers that poke.
create function public.poke(p_to uuid)
returns void
language plpgsql security invoker set search_path = ''
as $$
begin
  insert into public.pokes (from_id, to_id) values (auth.uid(), p_to)
  on conflict do nothing;
  delete from public.pokes where from_id = p_to and to_id = auth.uid();
end;
$$;

revoke all on public.pokes from public, anon, authenticated;
grant select, delete on public.pokes to authenticated;
grant insert (from_id, to_id) on public.pokes to authenticated;

revoke all on function public.set_status(text), public.poke(uuid) from public, anon;
grant execute on function public.set_status(text), public.poke(uuid) to authenticated;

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

-- Friend lists ----------------------------------------------------------------
-- Same audience as someone's posts: themselves and their friends. Anyone else
-- gets an empty list. Security definer because friendships are otherwise only
-- visible to the two people in them; pending requests are never included.

create function public.friends_of(p_user uuid)
returns table (id uuid, name text, avatar_url text)
language sql stable security definer set search_path = ''
as $$
  select p.id, p.name, p.avatar_url
    from public.friendships f
    join public.profiles p
      on p.id = case when f.requester_id = p_user then f.addressee_id else f.requester_id end
   where f.status = 'accepted'
     and p_user in (f.requester_id, f.addressee_id)
     and (p_user = auth.uid() or p_user in (select public.my_friend_ids()))
   order by p.name;
$$;

revoke all on function public.friends_of(uuid) from public, anon;
grant execute on function public.friends_of(uuid) to authenticated;

-- Photo storage --------------------------------------------------------------
-- Private bucket; the client shows photos through short-lived signed URLs.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('post-photos', 'post-photos', false, 5242880, array['image/jpeg']);

create policy "bestbuds: upload to own folder" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'post-photos'
    and split_part(name, '/', 1) = (select auth.uid())::text
  );

create policy "bestbuds: see photos in visible posts" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'post-photos'
    and (
      split_part(name, '/', 1) = (select auth.uid())::text
      or exists (select 1 from public.posts p where p.photos @> array[objects.name])
    )
  );

create policy "bestbuds: delete own photos" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'post-photos'
    and split_part(name, '/', 1) = (select auth.uid())::text
  );

commit;
