# Unified Notification API v1

Enterprise-grade notification system consolidating ALL notification channels
into a single, cohesive API.

## Features

- **Multi-Channel Delivery**: Email, Push, SMS, In-App
- **Smart Routing**: Automatically routes based on user preferences
- **Quiet Hours**: Respects user quiet hours with timezone support
- **Do Not Disturb**: Temporary notification blocking
- **Digest Batching**: Hourly, daily, and weekly digests
- **Priority Levels**: Critical, high, normal, low
- **Fallback Chains**: Push fails → Email → SMS
- **Scheduled Delivery**: Send at specific times
- **Delivery Tracking**: Comprehensive cross-channel tracking
- **Rate Limiting**: Per-user and per-channel limits
- **Circuit Breakers**: Per-provider resilience
- **Enterprise Audit**: Full audit trail

## New Registration Enrichment

`POST /trigger/new-user` (the `public.profiles` insert trigger) renders the
admin Telegram message with the best available full name, device identity and
approximate location. The trigger payload only carries the profile row, so
the handler reads `auth.users.raw_user_meta_data` with the service-role
client and merges it with the profile:

| Message field           | Primary source                                                      | Fallbacks                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Name                    | `profiles.first_name` + `second_name`                               | auth `last_name`, `name`, `full_name`, `nickname`                                                                              |
| Device                  | `signup_client.user_agent` parsed model and OS                      | `signup_client.device_model`, `platform`, `app_version`; Kong gateway capture from the request User-Agent; Telegram bot marker |
| OS                      | User-Agent OS                                                       | `signup_client.platform` for iOS/iPadOS/Android; `unavailable`                                                                 |
| Client                  | User-Agent app name or browser                                      | `FoodShare <app_version>` or `FoodShare app` for native platform metadata; `unavailable`                                       |
| Device type             | User-Agent form factor (`Mobile`, `Tablet`, `Desktop`, `Bot`)       | `signup_client.platform` / model hints (native metadata overrides a library User-Agent); `Unknown`                             |
| User-Agent              | raw `signup_client.user_agent` from the signup request              | `unavailable`                                                                                                                  |
| Location                | `signup_location` (device); browser IP lookup (web)                 | native IP lookup without stored location; approximate stored metadata when lookup fails; `approximate location unavailable`    |
| City / Region / Country | lookup or `signup_location` fields                                  | per-field `unavailable`                                                                                                        |
| Coordinates             | lookup or `signup_location`: 4 decimals (~11 m) for device/GPS data | 2 decimals (~1 km) for IP/approximate data; `unavailable`                                                                      |
| Location source         | `IP lookup`, or `signup metadata (<signup_location.source>)`        | `unavailable`                                                                                                                  |
| Location accuracy       | `signup_location.accuracy` or `accuracy_m` in meters                | `unavailable`                                                                                                                  |

The web email/password action sends `signup_client` from the incoming browser
request. It derives the client IP from `cf-connecting-ip`, `true-client-ip`
or `x-real-ip` first, then uses the nearest valid `x-forwarded-for` hop; the
first forwarded entry is caller-controlled and is ignored when a later valid
hop exists. The shared edge IP helper and the Kong signup pre-function apply
the same precedence. Native app signups send a device model, platform and app version but no IP or User-Agent. The Kong `pre-function` plugin on the
`/auth/v1/signup`, `/auth/v1/otp` and `/auth/v1/magiclink` routes fills
only the missing `user_agent` and `ip` from the request (both the request
header and a client-supplied metadata User-Agent are capped at 500
characters), always stamps the verified connection IP as
`gateway_ip`, and marks a captured device `"source": "gateway"`. The notifier
labels that device as inferred from the signup request. Email OTP and magic
link signups therefore get the browser device and IP location too, because
GoTrue creates the user from the `data` object that this hook fills on
`/otp` and `/magiclink`. Native metadata overrides a library User-Agent such as
`okhttp/4.12.0` or CFNetwork: the client stays `FoodShare <version>` and the
device type comes from the explicit platform/model instead of `Bot`.
Telegram bot signups are left alone and keep the explicit bot marker (device
`Telegram bot`, device type `Bot`).

`signup_location` is optional client metadata. A stored location with device
or GPS precision (`source` naming `gps`, `device`, `browser_geolocation`,
`fused`, `location_services` or `core_location`) wins for native and web
signups and keeps four decimals (~11 m) plus optional accuracy. Approximate
stored metadata is a fallback for web signups behind the browser-IP lookup,
and the only stored option for native signups without device coordinates.
When no stored location is usable, the captured IP is looked up: native
signups prefer Kong's `gateway_ip` over a client-supplied `ip`; web signups
use the browser IP, or `gateway_ip` when the browser IP is missing, malformed,
or not public. The lookup tries
`ipwho.is` first and the HTTPS `ipapi.co` provider second (override with
`SIGNUP_GEOLOCATION_BASE_URL` and `SIGNUP_GEOLOCATION_FALLBACK_URL`; a
fallback URL may contain `{ip}`). Each attempt is bounded at 1.2 seconds and
the whole lookup at 2.5 seconds, so a slow provider cannot hold the
notification open. Malformed addresses and common non-public ranges (private,
loopback, link-local, carrier-grade NAT, multicast, documentation and other
special-use IPv4/IPv6 ranges including Teredo, benchmarking and AS112/AMT
blocks) are rejected locally without a provider request and fall back to
stored approximate metadata or `unavailable`. Every missing
device or location field is rendered with an explicit `unavailable` marker (or
`Unknown` for an unknown device type); no field is silently omitted. A
city-state whose city and country share one name is shown once.

```json
{
  "signup_client": {
    "platform": "web",
    "ip": "203.0.113.10",
    "user_agent": "Mozilla/5.0 ..."
  },
  "signup_location": {
    "latitude": 34.0522,
    "longitude": -118.2437,
    "city": "Los Angeles",
    "region": "California",
    "country": "United States",
    "country_code": "US",
    "source": "browser_geolocation",
    "accuracy": 15
  }
}
```

The admin message includes the raw User-Agent string from the signup request
(HTML-escaped, capped at 500 characters, with control characters flattened to
spaces so metadata cannot add spoofed lines) and never renders the raw IP. IP and
approximate locations are labelled approximate with coordinates rounded to two
decimals (~1 km); device/GPS locations are labelled `device location` with
four-decimal coordinates (~11 m) and their accuracy (`±N m` when reported).
The location source is noted as `IP lookup` or `signup metadata (<source>)`.
When no location was captured the message says
`approximate location unavailable` and each structured location field says
`unavailable`; when no device was captured it says
`Unknown device (not reported)` with `unavailable` OS, client and User-Agent.
It never guesses.

After the notification is built and sent, the handler replaces `signup_client`
with a copy without `ip` and `user_agent` and clears `signup_location`
(top-level merge, best effort, 2 s deadline; GoTrue deletes a metadata key
set to `null`). Device label, app version, `platform`, `source` and Kong's
`gateway_ip` (kept for the signup velocity trigger and probe cleanup) remain.
If email auto-confirm issues a session at signup, that first session can carry
the raw values or location until the scrub completes; with confirmation
required no session exists yet.

Direct OAuth provider signups (Google, Facebook and Apple through
`/auth/v1/callback`, and native Apple through
`/auth/v1/token?grant_type=id_token`) bypass the signup action and the `/otp`
and `/magiclink` routes. The Kong `oauth-signup-capture` plugin records the
callback or id-token request IP and User-Agent in the short-lived
`public.oauth_signup_context` table; GoTrue's after-user-created hook links
that row to the new user before the PKCE flow state is consumed. The notifier
polls for the linked row, merges it into an in-memory metadata copy, renders
the same device and approximate location fields, and clears the row after
delivery. Raw OAuth request values never enter `auth.users` metadata. A callback
that never creates a user is pruned after one hour. Partial `signup_client`
metadata is completed from the linked context without overwriting fields the
client already supplied.

Signup paths with no device or location capture (for example Telegram bot
signups, which carry an explicit source) still render the explicit markers
(`Unknown device (not reported)`, `Bot`, or `unavailable`) rather than omitting
fields.

The new-user trigger response records the `profileId`, resolved `device`,
`deviceInferred`, `location` and `locationAvailable`. The deploy proof reads
that stored answer from `net._http_response`, so it can show which signup the
message belonged to and what device/location the message carried. The native
smoke probe sends device GPS metadata, so the deploy also proves the close
location fields, their four-decimal coordinates and accuracy, and the scrub
that removes `signup_location` afterwards. A passwordless `/auth/v1/otp` probe
proves the magic-link gateway capture and notification end to end. An OAuth
probe starts a real provider PKCE flow, posts the provider callback through
Kong, links the captured context through the after-user-created hook as
`supabase_auth_admin`, and proves the notification carries the callback
device, approximate IP location and post-delivery context cleanup.

A signup can ask for the rendered message in that response with
`delivery_proof: true` in its metadata. The deploy probe does this, so its
stored answer carries the message text (name, email, source, device label, OS,
client, device type, raw User-Agent, structured location with source,
coordinates, accuracy and join time; truncated to 1,500 characters). Other
signups never include the text:
their names, emails and locations stay out of the pg_net response table.

## Architecture

```
api-v1-notifications/
├── index.ts                    # Main router
├── lib/
│   ├── types.ts               # TypeScript definitions
│   ├── validation.ts          # Zod schemas
│   ├── auth.ts                # Multi-mode authentication
│   ├── orchestrator.ts        # Channel routing & orchestration
│   ├── channels/
│   │   ├── index.ts           # Channel registry
│   │   ├── email.ts           # Email adapter (4 providers)
│   │   ├── push.ts            # Push adapter (FCM, APNs, WebPush)
│   │   ├── sms.ts             # SMS adapter (future)
│   │   └── in-app.ts          # In-app via Supabase Realtime
│   └── handlers/
│       ├── index.ts           # Handler exports
│       └── send.ts            # Send handlers
```

## API Endpoints

### Send Notifications

#### POST /send

Send a single notification.

```bash
curl -X POST https://your-project.supabase.co/functions/v1/api-v1-notifications/send \
  -H "Authorization: Bearer YOUR_JWT" \
  -H "Content-Type: application/json" \
  -d '{
    "userId": "uuid",
    "type": "new_message",
    "title": "New message",
    "body": "Hey, is the bread available?",
    "data": { "chatId": "xyz" },
    "channels": ["push", "email"],
    "priority": "high"
  }'
```

Response:

```json
{
  "success": true,
  "data": {
    "notificationId": "uuid",
    "userId": "uuid",
    "channels": [
      {
        "channel": "push",
        "success": true,
        "deliveredTo": ["device-token-1", "device-token-2"],
        "deliveredAt": "2024-01-01T10:00:00Z"
      },
      {
        "channel": "email",
        "success": true,
        "provider": "resend",
        "deliveredTo": ["user@example.com"],
        "deliveredAt": "2024-01-01T10:00:01Z"
      }
    ],
    "timestamp": "2024-01-01T10:00:00Z"
  }
}
```

#### POST /send/batch

Send multiple notifications in batch.

```bash
curl -X POST https://your-project.supabase.co/functions/v1/api-v1-notifications/send/batch \
  -H "Authorization: Bearer YOUR_JWT" \
  -H "Content-Type: application/json" \
  -d '{
    "notifications": [
      {
        "userId": "uuid1",
        "type": "new_message",
        "title": "Message 1",
        "body": "Body 1"
      },
      {
        "userId": "uuid2",
        "type": "new_message",
        "title": "Message 2",
        "body": "Body 2"
      }
    ],
    "options": {
      "parallel": true
    }
  }'
```

Response:

```json
{
  "success": true,
  "data": {
    "total": 2,
    "delivered": 2,
    "failed": 0,
    "scheduled": 0,
    "blocked": 0,
    "results": [...],
    "durationMs": 1234
  }
}
```

#### POST /send/template

Send notification using a template.

```bash
curl -X POST https://your-project.supabase.co/functions/v1/api-v1-notifications/send/template \
  -H "Authorization: Bearer YOUR_JWT" \
  -H "Content-Type: application/json" \
  -d '{
    "userId": "uuid",
    "template": "welcome",
    "variables": {
      "name": "John",
      "verificationUrl": "https://..."
    },
    "channels": ["email"]
  }'
```

### User Preferences

#### GET /preferences

Get user's notification preferences.

```bash
curl -X GET https://your-project.supabase.co/functions/v1/api-v1-notifications/preferences \
  -H "Authorization: Bearer YOUR_JWT"
```

Response:

```json
{
  "success": true,
  "data": {
    "settings": {
      "push_enabled": true,
      "email_enabled": true,
      "sms_enabled": false,
      "quiet_hours": {
        "enabled": true,
        "start": "22:00",
        "end": "08:00",
        "timezone": "America/New_York"
      },
      "dnd": {
        "enabled": false,
        "until": null
      }
    },
    "preferences": {
      "chats": {
        "push": { "enabled": true, "frequency": "instant" },
        "email": { "enabled": true, "frequency": "daily" }
      },
      "posts": {
        "push": { "enabled": true, "frequency": "instant" },
        "email": { "enabled": false, "frequency": "never" }
      }
    }
  }
}
```

#### PUT /preferences

Update notification preferences.

```bash
curl -X PUT https://your-project.supabase.co/functions/v1/api-v1-notifications/preferences \
  -H "Authorization: Bearer YOUR_JWT" \
  -H "Content-Type: application/json" \
  -d '{
    "push_enabled": true,
    "email_enabled": true,
    "quiet_hours": {
      "enabled": true,
      "start": "22:00",
      "end": "08:00",
      "timezone": "America/New_York"
    },
    "categories": {
      "chats": {
        "push": { "enabled": true, "frequency": "instant" },
        "email": { "enabled": true, "frequency": "daily" }
      }
    }
  }'
```

#### POST /preferences/dnd

Enable Do Not Disturb mode.

```bash
curl -X POST https://your-project.supabase.co/functions/v1/api-v1-notifications/preferences/dnd \
  -H "Authorization: Bearer YOUR_JWT" \
  -H "Content-Type: application/json" \
  -d '{
    "duration_hours": 24
  }'
```

#### DELETE /preferences/dnd

Disable Do Not Disturb mode.

```bash
curl -X DELETE https://your-project.supabase.co/functions/v1/api-v1-notifications/preferences/dnd \
  -H "Authorization: Bearer YOUR_JWT"
```

### Digest Processing (Cron)

#### POST /digest/process

Process queued digest notifications.

```bash
curl -X POST https://your-project.supabase.co/functions/v1/api-v1-notifications/digest/process \
  -H "Authorization: Bearer SERVICE_ROLE_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "frequency": "daily",
    "limit": 100,
    "dryRun": false
  }'
```

### Webhooks

#### POST /webhook/:provider

Handle delivery events from providers (Resend, Brevo, SES, MailerSend, FCM,
APNs).

```bash
# Called by provider with signature verification
POST https://your-project.supabase.co/functions/v1/api-v1-notifications/webhook/resend
```

### Dashboard & Health

#### GET /health

Health check endpoint.

```bash
curl https://your-project.supabase.co/functions/v1/api-v1-notifications/health
```

Response:

```json
{
  "status": "healthy",
  "version": "1.0.0",
  "timestamp": "2024-01-01T10:00:00Z"
}
```

#### GET /stats

Get system statistics.

```bash
curl https://your-project.supabase.co/functions/v1/api-v1-notifications/stats
```

#### GET /dashboard

Get dashboard metrics.

```bash
curl https://your-project.supabase.co/functions/v1/api-v1-notifications/dashboard \
  -H "Authorization: Bearer YOUR_JWT"
```

## Authentication

The API supports multiple authentication modes:

- **none**: Public endpoints (`/health`, `/stats`)
- **jwt**: Standard user authentication (most endpoints)
- **service**: Service-to-service (`/digest/process`, internal calls)
- **webhook**: Webhook signature verification (`/webhook/:provider`)
- **admin**: Admin operations (`/admin/*` routes - JWT + admin role)

## Notification Types

- `new_message` - New chat message
- `listing_favorited` - Listing favorited
- `listing_expired` - Listing expired
- `arrangement_confirmed` - Arrangement confirmed
- `arrangement_cancelled` - Arrangement cancelled
- `arrangement_completed` - Arrangement completed
- `challenge_complete` - Challenge completed
- `challenge_reminder` - Challenge reminder
- `review_received` - Review received
- `review_reminder` - Review reminder
- `system_announcement` - System announcement
- `moderation_warning` - Moderation warning
- `account_security` - Account security alert
- `welcome` - Welcome email
- `verification` - Email verification
- `password_reset` - Password reset
- `digest` - Digest notification

## Categories

- `posts` - Posts & Listings
- `forum` - Forum posts
- `challenges` - Challenges
- `comments` - Comments
- `chats` - Messages
- `social` - Social (likes, follows)
- `system` - System notifications
- `marketing` - Marketing & newsletters

## Channels

- `push` - Push notifications (FCM, APNs, WebPush)
- `email` - Email (Resend, Brevo, AWS SES, MailerSend)
- `sms` - SMS (future)
- `in_app` - In-app (Supabase Realtime)

## Priority Levels

- `critical` - Always delivered, bypasses all restrictions
- `high` - High priority, bypasses quiet hours
- `normal` - Normal priority (default)
- `low` - Low priority, can be batched

## Frequencies

- `instant` - Send immediately
- `hourly` - Batch into hourly digest
- `daily` - Batch into daily digest
- `weekly` - Batch into weekly digest
- `never` - Don't send

## Database Tables

Required tables (see migration file):

- `notification_delivery_log` - Track all deliveries across channels
- `notification_queue` - Queue for scheduled/digest notifications
- `notification_digest_queue` - Queue for digest batching
- `in_app_notifications` - In-app notification storage
- `email_suppressions` - Email suppression list

## Environment Variables

Required secrets:

```bash
# Supabase
SUPABASE_URL
SUPABASE_SERVICE_ROLE_KEY
SUPABASE_ANON_KEY

# Email Providers
RESEND_API_KEY
BREVO_API_KEY
AWS_ACCESS_KEY_ID
AWS_SECRET_ACCESS_KEY
AWS_REGION
MAILERSEND_API_KEY

# Push Providers
FCM_PROJECT_ID
FCM_CLIENT_EMAIL
FCM_PRIVATE_KEY
APNS_KEY_ID
APNS_PRIVATE_KEY
APPLE_TEAM_ID
VAPID_PUBLIC_KEY
VAPID_PRIVATE_KEY

# Webhook Secrets
RESEND_WEBHOOK_SECRET
BREVO_WEBHOOK_SECRET
AWS_SES_WEBHOOK_SECRET
MAILERSEND_WEBHOOK_SECRET

# Optional
INTERNAL_SERVICE_SECRET
```

## Deployment

```bash
# Deploy function
supabase functions deploy api-v1-notifications

# Apply database migrations
supabase db push

# Set environment variables
supabase secrets set RESEND_API_KEY=xxx
```

## Testing

```bash
# Health check
curl https://your-project.supabase.co/functions/v1/api-v1-notifications/health

# Send test notification
curl -X POST https://your-project.supabase.co/functions/v1/api-v1-notifications/send \
  -H "Authorization: Bearer YOUR_JWT" \
  -H "Content-Type: application/json" \
  -d '{
    "userId": "YOUR_USER_ID",
    "type": "system_announcement",
    "title": "Test Notification",
    "body": "This is a test",
    "priority": "normal"
  }'
```

## Integration with Existing Systems

This API consolidates and replaces:

- `api-v1-email/` - Email operations
- `unified-notifications/` - Push notifications
- `send-digest-notifications/` - Digest processing
- `api-v1-notification-preferences/` - Preference management

All existing functions can continue to work, or migrate to use this unified API.

## Migration Path

1. Deploy `api-v1-notifications/`
2. Update client apps to call new endpoints
3. Set up cron jobs for digest processing
4. Configure webhook endpoints with providers
5. (Optional) Deprecate old notification functions

## Support

For issues or questions:

- Check function logs: `supabase functions logs api-v1-notifications`
- Review database logs for delivery tracking
- Test with `/health` endpoint first
