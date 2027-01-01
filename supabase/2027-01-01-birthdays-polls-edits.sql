-- For databases set up before schema.sql included profile editing, birthdays, poke
-- streaks, polls, post editing and replies. my_notifications() is replaced by
-- list_notifications() but left in place for tabs still running the older app.
begin;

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
-- A poll is a post whose body is the question. One vote each, which can change.
-- Whoever can see the post can vote and see who voted for what.

alter table public.posts drop constraint posts_kind_check;
alter table public.posts add constraint posts_kind_check check (kind in ('post', 'status', 'poll'));

create table public.poll_options (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts (id) on delete cascade,
  position smallint not null,
  label text not null check (btrim(label) <> '' and char_length(label) <= 100),
  unique (post_id, position),
  unique (id, post_id)
);

create table public.poll_votes (
  post_id uuid not null references public.posts (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  option_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id),
  foreign key (option_id, post_id) references public.poll_options (id, post_id) on delete cascade
);

create index poll_votes_user_idx on public.poll_votes (user_id);
create index poll_votes_option_idx on public.poll_votes (option_id);

alter table public.poll_options enable row level security;
alter table public.poll_votes enable row level security;

create policy "see options of visible polls" on public.poll_options
  for select to authenticated
  using (exists (select 1 from public.posts p where p.id = post_id));

create policy "see votes on visible polls" on public.poll_votes
  for select to authenticated
  using (exists (select 1 from public.posts p where p.id = post_id));

create policy "vote on visible polls as yourself" on public.poll_votes
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.posts p where p.id = post_id)
  );

create policy "change own vote" on public.poll_votes
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.posts p where p.id = post_id)
  );

create policy "take back own vote" on public.poll_votes
  for delete to authenticated
  using (user_id = (select auth.uid()));

-- Security definer because clients can't write kind or poll_options directly.
create function public.create_poll(p_question text, p_options text[])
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
  insert into public.posts (author_id, body, kind)
  values (auth.uid(), btrim(coalesce(p_question, '')), 'poll')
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
begin
  insert into public.poll_votes (post_id, user_id, option_id)
  select o.post_id, auth.uid(), o.id from public.poll_options o where o.id = p_option
  on conflict (post_id, user_id) do update set option_id = excluded.option_id;
  if not found then
    raise exception 'This poll isn''t available any more';
  end if;
end;
$$;

-- Editing posts ---------------------------------------------------------------
-- Text only, and not polls: people voted on the question as it was.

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
  for each row when (old.body is distinct from new.body)
  execute function public.stamp_edited_at();

create policy "edit own posts" on public.posts
  for update to authenticated
  using (author_id = (select auth.uid()) and kind <> 'poll')
  with check (author_id = (select auth.uid()));

-- Notification list -----------------------------------------------------------
-- Security invoker: the policies above still decide what the caller can see.
-- "reply" is a comment left after yours on someone else's post.

create function public.list_notifications()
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
         and c.created_at > (
           select min(mine.created_at) from public.post_comments mine
            where mine.post_id = c.post_id and mine.author_id = auth.uid())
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

-- Grants for the sections above -----------------------------------------------

revoke all on public.birthdays, public.poke_streaks, public.poll_options, public.poll_votes
  from public, anon, authenticated;
grant select, delete on public.birthdays to authenticated;
grant insert (user_id, month, day), update (user_id, month, day) on public.birthdays to authenticated;
grant select on public.poke_streaks, public.poll_options to authenticated;
grant select, delete on public.poll_votes to authenticated;
grant insert (post_id, user_id, option_id), update (option_id) on public.poll_votes to authenticated;
grant update (body) on public.posts to authenticated;

revoke all on function public.count_poke(), public.stamp_edited_at() from public, anon, authenticated;
revoke all on function
  public.update_profile(text, text), public.create_poll(text, text[]), public.vote(uuid),
  public.list_notifications()
  from public, anon;
grant execute on function
  public.update_profile(text, text), public.create_poll(text, text[]), public.vote(uuid),
  public.list_notifications()
  to authenticated;

commit;
