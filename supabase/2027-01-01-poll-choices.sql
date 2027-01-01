-- For databases set up before polls could take several votes each and choices added
-- by friends. Existing polls stay as they were: one vote, fixed choices.
begin;

alter table public.posts
  add column poll_multiple boolean not null default false,
  add column poll_open boolean not null default false;

alter table public.poll_options
  add column added_by uuid references public.profiles (id) on delete cascade,
  add constraint poll_options_position_check check (position between 1 and 10);
create index poll_options_added_by_idx on public.poll_options (added_by);

alter table public.poll_votes
  drop constraint poll_votes_pkey,
  add primary key (post_id, user_id, option_id);

drop policy "change own vote" on public.poll_votes;
revoke update (option_id) on public.poll_votes from authenticated;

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

grant delete on public.poll_options to authenticated;
grant insert (post_id, position, label, added_by) on public.poll_options to authenticated;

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

drop function public.create_poll(text, text[]);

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

create or replace function public.vote(p_option uuid)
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

revoke all on function public.replace_single_vote() from public, anon, authenticated;
revoke all on function
  public.create_poll(text, text[], boolean, boolean), public.add_poll_option(uuid, text)
  from public, anon;
grant execute on function
  public.create_poll(text, text[], boolean, boolean), public.add_poll_option(uuid, text)
  to authenticated;

commit;
