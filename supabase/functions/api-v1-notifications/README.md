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

| Message field           | Primary source                                                | Fallbacks                                                                                                                      |
| ----------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Name                    | `profiles.first_name` + `second_name`                         | auth `last_name`, `name`, `full_name`, `nickname`                                                                              |
| Device                  | `signup_client.user_agent` parsed model and OS                | `signup_client.device_model`, `platform`, `app_version`; Kong gateway capture from the request User-Agent; Telegram bot marker |
| OS                      | User-Agent OS                                                 | `signup_client.platform` for iOS/iPadOS/Android; `unavailable`                                                                 |
| Client                  | User-Agent app name or browser                                | `FoodShare <app_version>`; `unavailable`                                                                                       |
| Device type             | User-Agent form factor (`Mobile`, `Tablet`, `Desktop`, `Bot`) | `signup_client.platform` / model hints; `Unknown`                                                                              |
| User-Agent              | raw `signup_client.user_agent` from the signup request        | `unavailable`                                                                                                                  |
| Location                | `signup_client.ip` lookup or `signup_location`                | `approximate location unavailable`                                                                                             |
| City / Region / Country | lookup or `signup_location` fields                            | per-field `unavailable`                                                                                                        |
| Coordinates             | lookup or `signup_location`, rounded to 2 decimals (~1 km)    | `unavailable`                                                                                                                  |
| Location source         | `IP lookup`, or `signup metadata (<signup_location.source>)`  | `unavailable`                                                                                                                  |

The web email/password action sends `signup_client` from the incoming browser
request. Native app signups send a device model and app version but no IP or
User-Agent. The Kong `pre-function` plugin on `/auth/v1/signup` fills only the
missing `user_agent` and `ip` from the request and marks a captured device
`"source": "gateway"`. The notifier labels that device as inferred from the
signup request. Client-supplied fields always win, and Telegram bot signups are
left alone and keep the explicit bot marker (device `Telegram bot`, device
type `Bot`).

`signup_location` is optional client metadata. When it is absent, the captured
IP is looked up once. Web signups send the browser IP; native signups get the
gateway's nearest proxy IP. Every missing device or location field is rendered
with an explicit `unavailable` marker (or `Unknown` for an unknown device
type); no field is silently omitted. The geolocation lookup is bounded at 2.5
seconds and attempted at most once, so a slow or failing provider cannot hold
the notification open.

```json
{
  "signup_client": {
    "platform": "web",
    "ip": "203.0.113.10",
    "user_agent": "Mozilla/5.0 ..."
  },
  "signup_location": {
    "latitude": 34.05,
    "longitude": -118.24,
    "city": "Los Angeles",
    "region": "California",
    "country": "United States",
    "country_code": "US",
    "source": "ip_geolocation"
  }
}
```

The admin message includes the raw User-Agent string from the signup request
(HTML-escaped, capped at 500 characters) and never renders the raw IP. Every
location is labelled approximate, coordinates are rounded to two decimals
(~1 km), and the location source is noted as `IP lookup` or
`signup metadata (<source>)`. When no location was captured the message says
`approximate location unavailable` and each structured location field says
`unavailable`; when no device was captured it says
`Unknown device (not reported)` with `unavailable` OS, client and User-Agent.
It never guesses.

After the notification is built and sent, the handler replaces `signup_client`
with a copy without `ip` and `user_agent` (top-level merge, best effort, 2 s
deadline). Device label, app version, `platform`, `source`, Kong's
`gateway_ip` (kept for the signup velocity trigger) and the resolved
`signup_location` remain. If email auto-confirm issues a session at signup,
that first session can carry the raw values until the scrub completes; with
confirmation required no session exists yet. No new tables or columns are
introduced.

Signup paths that do not capture `signup_client` (Telegram bot signups, or
OAuth, magic-link and Apple flows that bypass the signup action) still render
the explicit device and location markers (`Unknown device (not reported)`,
`Bot`, or `unavailable`) rather than omitting fields.

The new-user trigger response records the `profileId`, resolved `device`,
`deviceInferred`, `location` and `locationAvailable`. The deploy proof reads
that stored answer from `net._http_response`, so it can show which signup the
message belonged to and what device/location the message carried.

A signup can ask for the rendered message in that response with
`delivery_proof: true` in its metadata. The deploy probe does this, so its
stored answer carries the message text (name, email, source, device label, OS,
client, device type, raw User-Agent, structured location with source, join
time; truncated to 1,500 characters). Other signups never include the text:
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
