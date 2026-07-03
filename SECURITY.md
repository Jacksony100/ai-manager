# Security Policy

## Supported Versions

| Version  | Supported |
| -------- | --------- |
| 0.1.x    | ✅ (open beta) |
| < 0.1    | ❌        |

## Reporting a Vulnerability

**Please do not open a public issue for security vulnerabilities.**

Report privately via GitHub:

1. Go to the [Security Advisories](https://github.com/Jacksony100/ai-manager/security/advisories/new) page.
2. Click **Report a vulnerability** and describe the issue, impact, and steps to reproduce.

We aim to acknowledge reports within a few days and will coordinate a fix and
disclosure timeline with you.

## Scope & hardening notes

This is **beta** software. When running it:

- Run on a **test account** and keep `PAYMENTS_MODE=mock` until you have verified behavior end to end.
- Keep all secrets in `.env` / environment only — never commit them. `.env*` is gitignored.
- Keep `REPLY_VALIDATOR_ENABLED=true` in production; it gates model/prompt leaks, false-identity claims, PII and overpromises.
- Restrict the admin panel: set a strong `ADMIN_PASSWORD` / `ADMIN_API_TOKEN` and do not expose it publicly without auth.
- The YooKassa secret key lives only in `env`, never in the database or the repo.

Thank you for helping keep users of this project safe.
