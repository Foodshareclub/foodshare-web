-- Localized rows supply copy. The base template controls routing and priority.
INSERT INTO public.notification_templates (
  name, type, title_template, body_template, channels, priority
) VALUES
  (
    'welcome:es',
    'welcome',
    '¡Te damos la bienvenida a FoodShare, {{username}}!',
    'Hola, {{username}}. Gracias por unirte a FoodShare. ¡Empieza a compartir alimentos con tu comunidad!',
    ARRAY['push', 'email', 'in_app'],
    'normal'
  ),
  (
    'new_message:es',
    'new_message',
    'Nuevo mensaje de {{sender_name}}',
    '{{sender_name}} te ha enviado un mensaje: «{{message_preview}}»',
    ARRAY['push', 'in_app'],
    'high'
  ),
  (
    'listing_nearby:es',
    'new_listing_nearby',
    '¡Hay una nueva publicación cerca de ti!',
    '{{poster_name}} acaba de publicar «{{listing_title}}» a {{distance}} de ti.',
    ARRAY['push', 'in_app'],
    'normal'
  )
ON CONFLICT (name) DO NOTHING;
