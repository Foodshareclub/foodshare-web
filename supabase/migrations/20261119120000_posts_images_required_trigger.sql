-- Backstop: no posts INSERT may persist zero images.
--
-- The silent-absence defect: listings stored with an empty `images` array
-- (or NULL) render as a static icon placeholder on every client,
-- indistinguishable from "not fetching". The API create path already
-- guarantees at least one image before commit (the handler runs the
-- cover-ensure path and then the `validate_listing` RPC, fail-closed,
-- before inserting), and `validate_listing` itself rejects 0 and >3 images.
-- This trigger is the last line for every path that bypasses both:
-- direct SQL, seed scripts, admin tooling, future RPCs.
--
-- INSERT-only, deliberately. An update that clears images is not yet a
-- persisted zero-image row until it commits empty; the update path stays
-- owned by `validate_listing_update` plus the wave's cover-ensure floor,
-- and widening this trigger to UPDATE would start rejecting rows the
-- create-path hook (listing_enrich_queue) still needs to move.
--
-- The 1-3 upper bound is NOT enforced here: `validate_listing`
-- (VALIDATION_TOO_MANY) and the API schema own it. A 4-image direct
-- insert is that gate's to reject, not this backstop's — the backstop is
-- the floor (>= 1), nothing more.
--
-- Card: t_20c41011 (cover-guarantee wave, DB trigger backstop).

create or replace function public.require_post_images()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    if new.images is null then
        raise exception 'posts cannot be stored without at least one image (images = NULL); supply at least one image URL before the insert commits'
            using errcode = 'check_violation';
    end if;
    if array_length(new.images, 1) is null
        or array_length(new.images, 1) = 0 then
        raise exception 'posts cannot be stored without at least one image (images = {}); supply at least one image URL before the insert commits'
            using errcode = 'check_violation';
    end if;
    return new;
end;
$$;

comment on function public.require_post_images() is
    'BEFORE INSERT backstop: reject posts rows that would persist zero images (images NULL or empty). The 1-3 upper bound is owned by validate_listing; this trigger is the floor for all non-API paths.';

create trigger posts_images_required_trg
before insert on public.posts
for each row
execute function public.require_post_images();
