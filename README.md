# bestbuds

A small social network: Google sign-in, friends, posts with text and photos, tagging, polls, likes, comments, statuses, pokes, birthdays, and a feed.
Vite + React, Supabase (auth, Postgres, storage), hosted on Vercel.

Live at https://bestbuds-app.vercel.app. It shares a Supabase project with `people-memory` and
`ticket-to-ride`. Deploy with `vercel deploy --prod`.

## Setup

1. **Database**: run `supabase/schema.sql` once in the Supabase SQL editor. It is a single
   transaction and can share a project with another app; if a table name is taken it changes nothing.
2. **Google sign-in**: enable Google under Authentication → Providers. A project that already has
   it needs no change in Google Cloud. A new project needs the OAuth client ID and secret, with
   `https://<project>.supabase.co/auth/v1/callback` added to the client's redirect URIs.
3. **Redirects**: under Authentication → URL Configuration, add `http://localhost:5173` and the
   production URL to the redirect list. Otherwise sign-in lands on the project's Site URL.
4. **Keys**: copy `.env.example` to `.env.local` and fill it in. Set the same variables in Vercel.
5. **Photos**: create a private Cloudflare R2 bucket and an API token limited to it (object read and
   write). Allow `PUT` from the site's addresses in the bucket's CORS settings, with the headers
   `content-type` and `cache-control`.

```
npm install
npm run dev     # http://localhost:5173
npm test        # checks the access rules against an in-process Postgres
```

## Who can see what

Enforced by row level security in `supabase/schema.sql`, not by the client.

- Names and avatars: anyone signed in. Uploaded avatars sit behind unguessable links (`api/avatar.js`)
- Posts and their photos: the author, the author's friends, and anyone tagged
- Posts on someone's profile: the writer, that person and that person's friends. Either of the two can
  delete it
- Likes and comments: whoever can see the post, who can also add their own and like comments
- Only people who can already see a post can be mentioned in its comments
- Comments can be deleted by their writer, the post's author, or the owner of the profile it's on
- Notifications are worked out from the same data and shown only to the person they're for
- Shared links only open for people who could already see the post
- Friend lists and birthdays: the person and their friends
- Poll votes: whoever can see the poll, with names
- Friend requests and pokes: the two people involved
- Deleting an account removes everything in bestbuds but not the login, which other apps share
- People can tag themselves and friends in their own posts, and anyone tagged can remove their own tag

## Push notifications

After someone does something, their app calls `api/push.js`, which asks the database who hasn't been
told about what and sends it to their devices. It needs `CRON_SECRET` (below) and a key pair from
`npx web-push generate-vapid-keys`: `VITE_VAPID_PUBLIC_KEY`, and `VAPID_PRIVATE_KEY`, which is secret.
iPhones only allow notifications once the site has been added to the home screen.

## Email digest

**Paused**, because its emails went to spam. To resume, set `VITE_EMAIL_DIGEST=on` and add this to
`vercel.json`: `"crons": [{ "path": "/api/digest", "schedule": "0 14 * * *" }]`

Vercel calls `api/digest.js` once a day, and anyone with unread notifications gets one email. It needs:

- `CRON_SECRET`, a long random value. The database only answers to it, so store its SHA-256 there:
  `insert into digest_key (key_hash) values ('<hash>');`
- A way to send, either of:
  - `MAIL_SCRIPT_URL`: the web app address of `scripts/send-mail.gs`, deployed at script.google.com
    from the sending Google account. Its `KEY_HASH` is the SHA-256 of `mailKey(CRON_SECRET)` in
    `api/_mail.js`.
  - `SMTP_USER` and `SMTP_PASS`, plus `SMTP_HOST`, `SMTP_PORT` and `MAIL_FROM` if it isn't Gmail.

## Photos

Photos are shrunk in the browser to a 1600px JPEG and an 800px copy for the feed, which also strips
location data. They go straight to a private Cloudflare R2 bucket. `api/photos.js` hands out the
links: it asks Supabase for the post as the person viewing, so the same rules decide who sees a
photo. Links last up to two hours. Each person can store 400 MB, which keeps 25 people inside R2's
free 10 GB. Photos posted before R2 are still in Supabase storage and keep working.
