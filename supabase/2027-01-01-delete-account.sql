-- For databases set up before schema.sql included this. Lets people delete their
-- own profile; their posts, tags and friendships go with it (on delete cascade).
begin;
create policy "delete own profile" on public.profiles
  for delete to authenticated
  using (id = (select auth.uid()));
grant delete on public.profiles to authenticated;
commit;
