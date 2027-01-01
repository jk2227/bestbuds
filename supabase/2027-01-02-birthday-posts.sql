-- For databases set up before adding a birthday made a post. Birthdays that were
-- already there don't get one.
begin;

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

drop trigger posts_edited on public.posts;
create trigger posts_edited before update of body on public.posts
  for each row when (old.body is distinct from new.body and new.kind <> 'birthday')
  execute function public.stamp_edited_at();

alter policy "edit own posts" on public.posts
  using (author_id = (select auth.uid()) and kind in ('post', 'status'));

commit;
