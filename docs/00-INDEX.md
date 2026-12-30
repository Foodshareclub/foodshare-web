# FoodShare Documentation

## Getting Started

- [Installation](./01-getting-started/INSTALLATION.md) - Setup guide
- [Project Structure](./01-getting-started/PROJECT_STRUCTURE.md) - Codebase layout

## Development

- [Architecture](./02-development/ARCHITECTURE.md) - System design
- [Database Schema](./02-development/DATABASE_SCHEMA.md) - Data structure
- [Development Guide](./02-development/DEVELOPMENT_GUIDE.md) - Workflows
- [Style Guide](./02-development/STYLE_GUIDE.md) - Code conventions
- [Testing Guide](./02-development/TESTING_GUIDE.md) - QA and testing
- [Performance Guide](./02-development/PERFORMANCE_GUIDE.md) - Optimization
- [i18n Guide](./02-development/I18N_GUIDE.md) - Internationalization

## Features

- [Admin](./03-features/admin/README.md) - Admin dashboard
- [Authentication](./03-features/authentication/README.md) - Auth and OAuth
- [Edge Functions](./03-features/edge-functions/README.md) - Serverless functions
- [Email](./03-features/email/README.md) - Email system
- [Map](./03-features/map/README.md) - Leaflet and PostGIS
- [Navbar](./03-features/navbar/README.md) - Navigation
- [Posts](./03-features/posts/README.md) - User post management
- [Security](./03-features/security/README.md) - Security features
- [Storage](./03-features/storage/README.md) - File storage
- [Telegram Bot](./03-features/telegram-bot/README.md) - Bot integration

## Trust, Safety & Privacy

- [Playbook](./03-features/trust-safety/README.md) - Protection posture, verified inventory, gap review, prioritized controls
- [Community Guidelines](./03-features/trust-safety/COMMUNITY_GUIDELINES.md) - The public rule set (listings, blog, volunteering, conduct)
- [Privacy](./03-features/trust-safety/PRIVACY.md) - What we collect, why, retention, rights (draft — legal review pending)
- [Reporting & Appeals](./03-features/trust-safety/REPORTING_AND_APPEALS.md) - Harm-fixing and remedy paths
- [DSA Point of Contact](./03-features/trust-safety/DSA_POINT_OF_CONTACT.md) - Single public contact page, DSA scope analysis, coordinator-registration gate
- [Good Samaritan Attestation](./03-features/trust-safety/GOOD_SAMARITAN_ATTESTATION.md) - Not-unsafe-at-handover attestation in the food post flow (draft — legal review pending)
- [Moderator Training](./03-features/trust-safety/MODERATOR_TRAINING.md) - Decision vocabulary, HITL boundary, escalation, logging discipline
- [Calibration Protocol](./03-features/trust-safety/CALIBRATION.md) - Rating rounds, Cohen's κ thresholds, cadence, recalibration

## Deployment

- [Deployment Guide](./04-deployment/DEPLOYMENT_GUIDE.md) - Production setup (Podman/Quadlet)
- [Environment Setup](./04-deployment/ENVIRONMENT_SETUP.md) - Configuration
- [TLS PQC KEX Verification](./04-deployment/TLS_PQC_KEX_VERIFICATION.md) - X25519MLKEM768 measured + fallback policy (RFC 10024)

## Reference

- [API Reference](./05-reference/API_REFERENCE.md) - API documentation
- [Tech Stack](./context/TECH_STACK.md) - Technologies used
- [Utilities](./05-reference/UTILITIES.md) - Helper functions

## Monitoring & Operations

- [Graceful Degradation](./04-deployment/GRACEFUL_DEGRADATION.md) - What shows when the DB/functions are down: cached content, queued writes, clear errors
- [On-Call Rotation & Escalation Policy](./04-deployment/ON_CALL_AND_ESCALATION.md) - Lane-based rotation, P0/P1/P2 tiers, existing paging channels, monthly review
- [Sentry Integration](./SENTRY_INTEGRATION.md) - Error tracking and performance monitoring

## Outreach & Growth

- [Tester Recruitment Newsletter](./outreach/TESTER_RECRUITMENT_NEWSLETTER.md) - Recruiting web & iOS beta testers
- [SGC RCC Outreach](./outreach/SGC_RCC_Outreach_Email.md) - Regional Climate Collaboratives outreach
