-- Seed newly introduced mobile UI strings without replacing edited translations.
WITH labels(locale, location_settings, load_earlier) AS (
  VALUES
    ('ar', 'إعدادات الموقع', 'تحميل الرسائل الأقدم'),
    ('cs', 'Nastavení polohy', 'Načíst starší zprávy'),
    ('de', 'Standorteinstellungen', 'Ältere Nachrichten laden'),
    ('en', 'Location Settings', 'Load earlier messages'),
    ('es', 'Ajustes de ubicación', 'Cargar mensajes anteriores'),
    ('fr', 'Paramètres de localisation', 'Charger les messages précédents'),
    ('hi', 'स्थान की सेटिंग', 'पुराने संदेश लोड करें'),
    ('id', 'Pengaturan lokasi', 'Muat pesan yang lebih lama'),
    ('it', 'Impostazioni della posizione', 'Carica i messaggi precedenti'),
    ('ja', '位置情報の設定', '以前のメッセージを読み込む'),
    ('ko', '위치 설정', '이전 메시지 불러오기'),
    ('nl', 'Locatie-instellingen', 'Oudere berichten laden'),
    ('pl', 'Ustawienia lokalizacji', 'Wczytaj starsze wiadomości'),
    ('pt', 'Configurações de localização', 'Carregar mensagens anteriores'),
    ('ru', 'Настройки местоположения', 'Загрузить более ранние сообщения'),
    ('sv', 'Platsinställningar', 'Läs in äldre meddelanden'),
    ('th', 'การตั้งค่าตำแหน่ง', 'โหลดข้อความก่อนหน้า'),
    ('tr', 'Konum ayarları', 'Önceki mesajları yükle'),
    ('uk', 'Налаштування місцезнаходження', 'Завантажити попередні повідомлення'),
    ('vi', 'Cài đặt vị trí', 'Tải tin nhắn cũ hơn'),
    ('zh', '位置设置', '加载更早的消息')
)
UPDATE public.translations AS catalog
SET messages = catalog.messages || jsonb_build_object(
      'feed', jsonb_build_object('location_settings', labels.location_settings)
        || coalesce(catalog.messages->'feed', '{}'::jsonb),
      'messaging', jsonb_build_object('load_earlier', labels.load_earlier)
        || coalesce(catalog.messages->'messaging', '{}'::jsonb)
    ),
    version = greatest(
      to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISS'),
      catalog.version
    )
FROM labels
WHERE catalog.locale = labels.locale
  AND coalesce(jsonb_typeof(catalog.messages->'feed'), 'object') = 'object'
  AND coalesce(jsonb_typeof(catalog.messages->'messaging'), 'object') = 'object'
  AND (
    catalog.messages#>'{feed,location_settings}' IS NULL
    OR catalog.messages#>'{messaging,load_earlier}' IS NULL
  );
