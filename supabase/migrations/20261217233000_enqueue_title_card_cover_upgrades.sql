-- A stored title card keeps a listing publishable while the background worker
-- searches for a relevant reference image or generates an illustration.
create or replace function public.tg_listing_enrich_enqueue()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from unnest(new.images) as image
    where btrim(image) ~ '^https?://[^/[:space:]]+'
  ) or (tg_op = 'INSERT' and (
    new.post_type in ('fridge', 'foodbank')
    or new.metadata #>> '{cover,kind}' = 'title-card'
  )) then
    insert into public.listing_enrich_queue (post_id)
    values (new.id)
    on conflict (post_id) where status in ('pending', 'processing') do nothing;
  end if;
  return new;
end;
$$;
