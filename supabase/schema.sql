-- bestbuds schema. Run once in the Supabase SQL editor.
--
-- It is one transaction and never uses "if not exists", so if a name is already
-- taken in the project it fails without changing anything.
--
-- Who can see what (enforced here, not in the client):
--   profiles     any signed-in user
--   friendships, pokes  the two people involved (friends also see your friend list)
--   posts on someone's profile  the writer, that person and that person's friends
--   other posts, statuses  the author, the author's friends, and anyone tagged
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
  created_at timestamptz not null default now(),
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
    (user_id = (select auth.uid()) or user_id in (select public.my_friend_ids()))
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
grant select, delete on public.post_tags to authenticated;
grant insert (post_id, user_id) on public.post_tags to authenticated;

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
revoke all on function public.mark_notifications_seen(timestamptz) from public, anon;
grant execute on function public.mark_notifications_seen(timestamptz) to authenticated;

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

-- Editing your profile --------------------------------------------------------

-- p_avatar: null keeps the picture, 'google' goes back to the Google one, and
-- anything else must be a picture in the caller's own folder of the photo bucket.
create function public.update_profile(p_name text, p_avatar text default null)
returns public.profiles
language plpgsql security definer set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  result public.profiles;
begin
  if uid is null then
    raise exception 'Not signed in';
  end if;
  if p_avatar <> 'google'
     and p_avatar !~ ('^' || uid::text || '/avatar/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.jpg$') then
    raise exception 'That picture can''t be used';
  end if;
  update public.profiles p
     set name = btrim(p_name),
         avatar_url = case
           when p_avatar is null then p.avatar_url
           when p_avatar = 'google' then (
             select u.raw_user_meta_data ->> 'avatar_url' from auth.users u
              where u.id = uid
                and u.raw_user_meta_data ->> 'avatar_url' like 'https://lh3.googleusercontent.com/%')
           else '/api/avatar?path=' || p_avatar
         end
   where p.id = uid
  returning * into result;
  return result;
end;
$$;

-- Birthdays -------------------------------------------------------------------
-- Apart from profiles because only friends can see them. No year, on purpose.

create table public.birthdays (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  month smallint not null check (month between 1 and 12),
  day smallint not null,
  check (day between 1 and case when month = 2 then 29 when month in (4, 6, 9, 11) then 30 else 31 end)
);

alter table public.birthdays enable row level security;

create policy "see own and friends' birthdays" on public.birthdays
  for select to authenticated
  using (user_id = (select auth.uid()) or user_id in (select public.my_friend_ids()));

create policy "add own birthday" on public.birthdays
  for insert to authenticated
  with check (user_id = (select auth.uid()));

create policy "change own birthday" on public.birthdays
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "remove own birthday" on public.birthdays
  for delete to authenticated
  using (user_id = (select auth.uid()));

-- Poke streaks ----------------------------------------------------------------
-- Pokes going back and forth. Poking twice in a row or a week's gap starts over.

create table public.poke_streaks (
  low_id uuid not null references public.profiles (id) on delete cascade,
  high_id uuid not null references public.profiles (id) on delete cascade,
  count int not null,
  last_from uuid not null,
  last_at timestamptz not null,
  primary key (low_id, high_id),
  check (low_id < high_id)
);

create index poke_streaks_high_idx on public.poke_streaks (high_id);

alter table public.poke_streaks enable row level security;

create policy "see own poke streaks" on public.poke_streaks
  for select to authenticated
  using ((select auth.uid()) in (low_id, high_id));

create function public.count_poke()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.poke_streaks as s (low_id, high_id, count, last_from, last_at)
  values (least(new.from_id, new.to_id), greatest(new.from_id, new.to_id), 1, new.from_id, now())
  on conflict (low_id, high_id) do update
    set count = case
          when s.last_from <> excluded.last_from and s.last_at > now() - interval '7 days'
          then s.count + 1 else 1 end,
        last_from = excluded.last_from,
        last_at = excluded.last_at;
  return null;
end;
$$;

create trigger pokes_counted after insert on public.pokes
  for each row execute function public.count_poke();

-- Polls -----------------------------------------------------------------------
-- A poll is a post whose body is the question. Whoever can see the post can vote
-- and see who voted for what. Its author decides whether people can pick several
-- choices (poll_multiple) and add their own (poll_open).

alter table public.posts drop constraint posts_kind_check;
alter table public.posts add constraint posts_kind_check check (kind in ('post', 'status', 'poll'));
alter table public.posts
  add column poll_multiple boolean not null default false,
  add column poll_open boolean not null default false;

create table public.poll_options (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts (id) on delete cascade,
  position smallint not null check (position between 1 and 10),
  label text not null check (btrim(label) <> '' and char_length(label) <= 100),
  added_by uuid references public.profiles (id) on delete cascade, -- null for the original choices
  unique (post_id, position),
  unique (id, post_id)
);

create table public.poll_votes (
  post_id uuid not null references public.posts (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  option_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id, option_id),
  foreign key (option_id, post_id) references public.poll_options (id, post_id) on delete cascade
);

create index poll_options_added_by_idx on public.poll_options (added_by);
create index poll_votes_user_idx on public.poll_votes (user_id);
create index poll_votes_option_idx on public.poll_votes (option_id);

alter table public.poll_options enable row level security;
alter table public.poll_votes enable row level security;

create policy "see options of visible polls" on public.poll_options
  for select to authenticated
  using (exists (select 1 from public.posts p where p.id = post_id));

create policy "add choices to open polls, or your own" on public.poll_options
  for insert to authenticated
  with check (
    added_by = (select auth.uid())
    and exists (
      select 1 from public.posts p
       where p.id = post_id and p.kind = 'poll'
         and (p.poll_open or p.author_id = (select auth.uid()))
    )
  );

create policy "poll author or adder removes an added choice" on public.poll_options
  for delete to authenticated
  using (
    added_by is not null
    and (
      added_by = (select auth.uid())
      or exists (
        select 1 from public.posts p
         where p.id = post_id and p.author_id = (select auth.uid())
      )
    )
  );

create policy "see votes on visible polls" on public.poll_votes
  for select to authenticated
  using (exists (select 1 from public.posts p where p.id = post_id));

create policy "vote on visible polls as yourself" on public.poll_votes
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.posts p where p.id = post_id)
  );

create policy "take back own vote" on public.poll_votes
  for delete to authenticated
  using (user_id = (select auth.uid()));

-- In a pick-one poll, a new vote replaces the old one.
create function public.replace_single_vote()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if not (select p.poll_multiple from public.posts p where p.id = new.post_id) then
    delete from public.poll_votes v
     where v.post_id = new.post_id and v.user_id = new.user_id and v.option_id <> new.option_id;
  end if;
  return new;
end;
$$;

create trigger poll_votes_single before insert on public.poll_votes
  for each row execute function public.replace_single_vote();

-- Security definer because clients can't write kind or the poll settings directly.
create function public.create_poll(
  p_question text, p_options text[], p_multiple boolean default false, p_open boolean default false
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  new_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  if coalesce(cardinality(p_options), 0) not between 2 and 6 then
    raise exception 'A poll needs 2 to 6 choices';
  end if;
  insert into public.posts (author_id, body, kind, poll_multiple, poll_open)
  values (auth.uid(), btrim(coalesce(p_question, '')), 'poll', p_multiple, p_open)
  returning id into new_id;
  insert into public.poll_options (post_id, position, label)
  select new_id, o.position, btrim(o.label)
    from unnest(p_options) with ordinality as o (label, position);
  return new_id;
end;
$$;

create function public.vote(p_option uuid)
returns void
language plpgsql security invoker set search_path = ''
as $$
declare
  poll uuid;
begin
  select o.post_id into poll from public.poll_options o where o.id = p_option;
  if poll is null then
    raise exception 'This choice isn''t available any more';
  end if;
  insert into public.poll_votes (post_id, user_id, option_id)
  values (poll, auth.uid(), p_option)
  on conflict do nothing;
end;
$$;

-- Security invoker: the policy above decides who may add one.
create function public.add_poll_option(p_post uuid, p_label text)
returns uuid
language plpgsql security invoker set search_path = ''
as $$
declare
  free smallint;
  new_id uuid;
begin
  if exists (
    select 1 from public.poll_options o
     where o.post_id = p_post and lower(o.label) = lower(btrim(p_label))
  ) then
    raise exception 'That''s already one of the choices';
  end if;
  select min(n) into free from generate_series(1, 10) as n
   where not exists (
     select 1 from public.poll_options o where o.post_id = p_post and o.position = n);
  if free is null then
    raise exception 'A poll can have up to 10 choices';
  end if;
  insert into public.poll_options (post_id, position, label, added_by)
  values (p_post, free, btrim(p_label), auth.uid())
  returning id into new_id;
  return new_id;
end;
$$;

-- Editing posts ---------------------------------------------------------------
-- Text only, and not polls, since people voted on the question as it was, or
-- birthdays, which follow the profile.

alter table public.posts add column edited_at timestamptz;

create function public.stamp_edited_at()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.kind = 'status' and char_length(btrim(new.body)) not between 1 and 200 then
    raise exception 'A status needs 1 to 200 characters';
  end if;
  new.edited_at := now();
  return new;
end;
$$;

create trigger posts_edited before update of body on public.posts
  for each row when (old.body is distinct from new.body and new.kind <> 'birthday')
  execute function public.stamp_edited_at();

create policy "edit own posts" on public.posts
  for update to authenticated
  using (author_id = (select auth.uid()) and kind in ('post', 'status'))
  with check (author_id = (select auth.uid()));

-- Birthday posts ----------------------------------------------------------------
-- Adding a birthday tells friends with a post, whose body is the date. It follows
-- changes to the birthday and goes away with it. Posts and birthdays have the same
-- audience, so this shows nobody anything new.

alter table public.posts drop constraint posts_kind_check;
alter table public.posts add constraint posts_kind_check
  check (kind in ('post', 'status', 'poll', 'birthday'));

create function public.sync_birthday_post()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  date_text text;
begin
  if tg_op = 'DELETE' then
    delete from public.posts where author_id = old.user_id and kind = 'birthday';
    return null;
  end if;
  date_text := to_char(make_date(2000, new.month, new.day), 'FMMonth FMDD');
  if tg_op = 'INSERT' then
    insert into public.posts (author_id, body, kind) values (new.user_id, date_text, 'birthday');
  else
    update public.posts set body = date_text where author_id = new.user_id and kind = 'birthday';
  end if;
  return null;
end;
$$;

create trigger birthdays_posted after insert or update or delete on public.birthdays
  for each row execute function public.sync_birthday_post();

revoke all on function public.sync_birthday_post() from public, anon, authenticated;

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
    (user_id = (select auth.uid()) or user_id in (select public.my_friend_ids()))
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

-- Notification list -----------------------------------------------------------
-- Security invoker: the policies above still decide what the caller can see.
-- "reply" is a comment left after yours on someone else's post. A comment that
-- mentions you is listed as a mention only, not twice.

create function public.list_notifications()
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

-- Grants for the sections above -----------------------------------------------

revoke all on public.birthdays, public.poke_streaks, public.poll_options, public.poll_votes
  from public, anon, authenticated;
grant select, delete on public.birthdays to authenticated;
grant insert (user_id, month, day), update (user_id, month, day) on public.birthdays to authenticated;
grant select on public.poke_streaks, public.poll_options to authenticated;
grant select, delete on public.poll_votes to authenticated;
grant insert (post_id, user_id, option_id) on public.poll_votes to authenticated;
grant delete on public.poll_options to authenticated;
grant insert (post_id, position, label, added_by) on public.poll_options to authenticated;
grant update (body) on public.posts to authenticated;

revoke all on function
  public.count_poke(), public.stamp_edited_at(), public.replace_single_vote()
  from public, anon, authenticated;
revoke all on function
  public.update_profile(text, text), public.create_poll(text, text[], boolean, boolean),
  public.vote(uuid), public.add_poll_option(uuid, text), public.list_notifications()
  from public, anon;
grant execute on function
  public.update_profile(text, text), public.create_poll(text, text[], boolean, boolean),
  public.vote(uuid), public.add_poll_option(uuid, text), public.list_notifications()
  to authenticated;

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

-- Everyone due a digest, with what they missed.
create function public.digest_pending(p_key text)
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
