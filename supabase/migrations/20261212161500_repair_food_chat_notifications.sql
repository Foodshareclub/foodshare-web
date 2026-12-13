-- A stored food-chat message produces one inbox notification. The room
-- summary can change independently and contains an encrypted preview.
DROP TRIGGER IF EXISTS trigger_notify_new_chat_message ON public.room_participants;
DROP TRIGGER IF EXISTS trigger_notify_new_room_message ON public.rooms;
-- The baseline's third trigger, trigger_notify_new_message, already fires
-- notify_new_message(). The two bodies these triggers used are now unfired,
-- and the contract audit rejects an orphan trigger function.
DROP FUNCTION IF EXISTS public.notify_new_chat_message();
DROP FUNCTION IF EXISTS public.notify_new_room_message();

CREATE OR REPLACE FUNCTION public.notify_new_message() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  recipient_id uuid;
  listing_id bigint;
  sender_name text;
  locale text;
  notification_title text;
BEGIN
  SELECT CASE
           WHEN r.sharer = NEW.profile_id THEN r.requester
           WHEN r.requester = NEW.profile_id THEN r.sharer
         END, r.post_id
  INTO recipient_id, listing_id
  FROM public.rooms r
  WHERE r.id = NEW.room_id;

  IF recipient_id IS NULL OR recipient_id = NEW.profile_id THEN
    RETURN NEW;
  END IF;

  SELECT lower(replace(recipient.preferred_locale, '_', '-'))
  INTO locale
  FROM public.profiles recipient
  WHERE recipient.id = recipient_id;

  SELECT coalesce(nullif(trim(sender.nickname), ''),
                  nullif(trim(concat_ws(' ', sender.first_name, sender.second_name)), ''))
  INTO sender_name
  FROM public.profiles sender
  WHERE sender.id = NEW.profile_id;

  SELECT template.title_template
  INTO notification_title
  FROM public.notification_templates template
  WHERE template.is_active AND template.name IN (
    'new_message:' || locale,
    'new_message:' || substring(locale from '^([a-z]+-[a-z]{4})(-|$)'),
    'new_message:' || split_part(locale, '-', 1),
    'new_message'
  )
  ORDER BY CASE template.name
    WHEN 'new_message:' || locale THEN 0
    WHEN 'new_message:' || substring(locale from '^([a-z]+-[a-z]{4})(-|$)') THEN 1
    WHEN 'new_message:' || split_part(locale, '-', 1) THEN 2
    ELSE 3
  END
  LIMIT 1;

  INSERT INTO public.user_notifications (
    recipient_id, actor_id, type, title, room_id, post_id, data
  ) VALUES (
    recipient_id, NEW.profile_id, 'new_message',
    replace(coalesce(notification_title, 'New message from {{sender_name}}'),
            '{{sender_name}}', coalesce(sender_name, 'FoodShare')),
    NEW.room_id, listing_id,
    jsonb_build_object('room_id', NEW.room_id, 'post_id', listing_id,
                       'sender_name', sender_name)
  );

  RETURN NEW;
END;
$$;
