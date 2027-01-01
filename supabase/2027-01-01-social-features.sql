-- For databases set up before schema.sql included likes, comments, statuses and pokes.
begin;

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

commit;
