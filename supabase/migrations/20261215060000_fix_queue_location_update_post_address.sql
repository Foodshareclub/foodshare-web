-- t_32e54f24 site 3: queue_location_update() still wrote the dropped
-- location_update_queue.address column (table now carries post_address + status +
-- retry_count), so every post INSERT/UPDATE degraded to a WARNING via the
-- exception guard. Repaired to the current schema; ON CONFLICT (post_id) is
-- backed by location_update_queue_post_id_key. Body otherwise verbatim from the
-- live function.

CREATE OR REPLACE FUNCTION public.queue_location_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
    -- Skip location queueing if PostGIS is not available or for view-only updates
    IF TG_OP = 'UPDATE' AND 
       OLD.post_views IS DISTINCT FROM NEW.post_views AND
       OLD.post_address IS NOT DISTINCT FROM NEW.post_address THEN
        -- This is just a view count update, skip location processing
        RETURN NEW;
    END IF;
    
    -- Only process location updates when address actually changed
    IF TG_OP = 'INSERT' OR 
       (TG_OP = 'UPDATE' AND OLD.post_address IS DISTINCT FROM NEW.post_address) THEN
        -- Queue for location update (handled by separate process)
        INSERT INTO location_update_queue (post_id, post_address, created_at)
        VALUES (NEW.id, NEW.post_address, NOW())
        ON CONFLICT (post_id) DO UPDATE SET post_address = EXCLUDED.post_address, created_at = NOW();
    END IF;
    
    RETURN NEW;
EXCEPTION WHEN OTHERS THEN
    -- Log error but don't fail the transaction
    RAISE WARNING 'queue_location_update error: %', SQLERRM;
    RETURN NEW;
END;
$function$
;
