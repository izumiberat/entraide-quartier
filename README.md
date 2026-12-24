# entraide-quartier

Appli web d'entraide entre voisins, sans pub ni collecte de données.

A small, mobile-friendly bulletin board where verified neighbors post "J'ai besoin" (I need help) or "Je propose" (I can help), and get in touch through private messages. Only verified residents can read anything. Addresses are seen only by the admins who check sign-ups.

## How it works

- **Front end:** plain HTML, CSS and JavaScript in `site/`, no build step, no trackers, no third-party scripts at runtime (the Supabase client is vendored in `site/vendor/`). Hosted on GitHub Pages.
- **Back end:** [Supabase](https://supabase.com) in an EU region: email login (one-time code or link), PostgreSQL database with row-level security. The rules are in `supabase/schema.sql`.
- **Joining:** a neighbor signs in with their email, enters their first name, street and full address, then an admin generates a 6-character code in the admin screen and drops it in their mailbox. Entering the code unlocks the board.

## Setup

1. **Supabase project:** create a project in an EU region (Frankfurt or Paris).
2. **Database:** open *SQL Editor*, paste `supabase/schema.sql`, run it.
3. **Login emails:** in *Authentication › URL Configuration*, set the Site URL to the site's address and add it to the redirect URLs. Supabase's built-in email sender only sends a few emails per hour and its templates can't be edited, so before inviting neighbors set up custom SMTP (*Authentication › Emails › SMTP Settings*, e.g. with an EU provider such as Brevo). Then you can translate the emails into French and add the code (`{{ .Token }}`) to the Magic Link template.
4. **Config:** put the Project URL and the *publishable* key (Settings › API Keys) in `site/js/config.js`. Never put the `service_role` key anywhere in this repo.
5. **First admin:** sign in once on the site, then run the snippet at the end of `schema.sql` with your email.
6. **Hosting:** in the repo's *Settings › Pages*, set *Source* to *GitHub Actions*. Each push to `main` publishes `site/`.
7. **Custom domain:** in *Settings › Pages › Custom domain*, enter e.g. `entraide.izutech.fr`, and at your DNS provider add a `CNAME` record from `entraide` to `izumiberat.github.io`. Tick *Enforce HTTPS* once it's available.

8. **Email alerts:** in Brevo, create an API key (*Settings › SMTP & API › API Keys*; this is not the SMTP key). If *Security › Authorized IPs* blocks unknown IP addresses, turn that off for API keys, because Supabase's address isn't fixed. In Supabase, open *Vault* and add the key as a secret named `brevo_api_key`. Then paste `supabase/notifications.sql` in the *SQL Editor* and run it. The site address and sender are in the `email_config` table.

## Email alerts

| Email | Who | When |
| --- | --- | --- |
| "… vous a écrit" | the other person in the conversation | within about 5 minutes, at most one per conversation every 15 minutes |
| Daily summary | every verified member, unless turned off in *Profil* | 6 pm Paris time, only if a neighbor posted something new |
| "Nouvelle inscription" | admins | within about 5 minutes, at most one every 15 minutes |

Emails are plain text and never contain private messages or postal addresses. To check delivery, run `select kind, created_at, attempts, sent_at from email_outbox order by id desc` in the SQL Editor; for Brevo's error message, look at `net._http_response` (kept for 6 hours). A failed send is tried 5 times. To pause everything, delete the `brevo_api_key` secret.

## Run locally

```sh
cd site && python3 -m http.server 8000
```

Then open http://localhost:8000 (add `http://localhost:8000` to Supabase's allowed redirect URLs).

## Privacy

- Nothing is visible without a verified account; search engines are told not to index the site.
- Members see first name and street only. Full address and phone are visible to the person and admins only.
- Private messages are readable only by the two people in the conversation.
- `cleanup_old_posts()` closes expired posts and deletes closed posts after 6 months. Schedule it with Supabase's *pg_cron* (Database › Extensions) to run daily.

## Not yet included

Profile photos, choosing alert categories, editing a profile, account self-deletion, and admin tools beyond codes and reports. See the v1 spec for the full list.
