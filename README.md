# ogfb

A small social network: Google sign-in, friends, posts with text and photos, tagging, and a feed.
Vite + React, Supabase (auth, Postgres, storage), hosted on Vercel.

Live at https://ogfb.vercel.app. It shares a Supabase project with `people-memory` and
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
5. **Google Photos** (optional; the button is hidden without `VITE_GOOGLE_CLIENT_ID`): in the Google
   Cloud project, enable the Google Photos Picker API, add the
   `photospicker.mediaitems.readonly` scope to the consent screen, and add the site and
   `http://localhost:5173` to the OAuth client's authorized JavaScript origins.

```
npm install
npm run dev     # http://localhost:5173
npm test        # checks the access rules against an in-process Postgres
```

## Who can see what

Enforced by row level security in `supabase/schema.sql`, not by the client.

- Names and avatars: anyone signed in
- Posts and their photos: the author, the author's friends, and anyone tagged
- Friend requests and friendships: the two people involved
- Deleting an account removes everything in ogfb but not the login, which other apps share
- Only friends can be tagged, and a tagged person can remove their own tag

Photos are shrunk to 1600px JPEGs in the browser, which also strips location data.

## Google Photos

Google doesn't let apps browse a photo library. The composer opens Google's own picker instead and
only receives the photos chosen there. Access is asked for on first use, kept in memory and gone on
reload. `api/google-photo.js` (a Vercel function) downloads each picked photo, because Google's image
server refuses that request from a browser. From there photos are handled like any upload.
