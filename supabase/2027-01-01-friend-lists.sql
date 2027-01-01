-- For databases set up before schema.sql included friend lists.
begin;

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

commit;
