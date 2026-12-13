-- Seed translated copy while retaining the base templates' routing metadata.
INSERT INTO public.notification_templates (
  name, type, title_template, body_template, channels, priority
)
SELECT
  base.name || ':' || translation.locale,
  base.type,
  translation.title,
  translation.body,
  base.channels,
  base.priority
FROM (VALUES
  ('welcome', 'fr', 'Bienvenue sur FoodShare, {{username}} !',
    'Bonjour {{username}}, merci de nous avoir rejoints ! Partagez des aliments avec votre communauté.'),
  ('new_message', 'fr', 'Nouveau message de {{sender_name}}',
    '{{sender_name}} vous a envoyé un message : « {{message_preview}} »'),
  ('listing_nearby', 'fr', 'Une nouvelle annonce près de chez vous !',
    '{{poster_name}} vient de publier « {{listing_title}} » à {{distance}} de chez vous.'),
  ('welcome', 'de', 'Willkommen bei FoodShare, {{username}}!',
    'Hallo {{username}}, schön, dass du dabei bist! Teile Lebensmittel mit Menschen in deiner Nähe.'),
  ('new_message', 'de', 'Neue Nachricht von {{sender_name}}',
    '{{sender_name}} hat dir eine Nachricht geschickt: „{{message_preview}}“'),
  ('listing_nearby', 'de', 'Neues Angebot in deiner Nähe!',
    '{{poster_name}} hat gerade „{{listing_title}}“ in {{distance}} Entfernung veröffentlicht.'),
  ('welcome', 'pt', 'Damos-te as boas-vindas à FoodShare, {{username}}!',
    'Olá, {{username}}! Agradecemos a tua participação. Partilha alimentos com a tua comunidade.'),
  ('new_message', 'pt', 'Nova mensagem de {{sender_name}}',
    '{{sender_name}} enviou-te uma mensagem: «{{message_preview}}»'),
  ('listing_nearby', 'pt', 'Novo anúncio perto de ti!',
    '{{poster_name}} acabou de publicar «{{listing_title}}» a {{distance}} de ti.'),
  ('welcome', 'pt-br', 'Boas-vindas ao FoodShare, {{username}}!',
    'Olá, {{username}}! Agradecemos por fazer parte do FoodShare. Compartilhe alimentos com a sua comunidade.'),
  ('new_message', 'pt-br', 'Nova mensagem de {{sender_name}}',
    '{{sender_name}} enviou uma mensagem para você: “{{message_preview}}”'),
  ('listing_nearby', 'pt-br', 'Novo anúncio perto de você!',
    '{{poster_name}} acabou de publicar “{{listing_title}}” a {{distance}} de você.')
) AS translation(template_name, locale, title, body)
JOIN public.notification_templates AS base ON base.name = translation.template_name
ON CONFLICT (name) DO NOTHING;
