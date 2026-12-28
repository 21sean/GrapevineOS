# Hosting the iPhone event feed

A Firebase Hosting site on the [Spark plan](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans)
can serve one public file over HTTPS. The existing Grapevine database and
ingestion jobs stay where they are. This site needs no Cloud Run service,
database credentials, login endpoint or chat proxy.

## Prepare the snapshot

From the GrapevineOS root with the server's local environment configured,
run the following command.

```sh
npm exec --workspace grapevine-server -- tsx scripts/export-ios-feed.ts
```

Review `server/hosting/public/events.json` before publishing it. The export
includes non-promoted web discoveries with an HTTPS source and resolves
recurrences to their next occurrence in the city's timezone. It omits
manual entries, newsletter imports, demo listings, ticket links and
internal fields. Street addresses and approved image links may be included.
Check the visible text, addresses and links for suitability for
public distribution. The export stays out of Git.

## Publish after review

Choose a dedicated Firebase project with billing disabled. Use the
Firebase CLI from `server/hosting`. Replace PROJECT_ID with the verified
project ID. This command publishes the entire public directory to that
project's default Hosting site. Keep only `events.json` there.

```sh
firebase deploy --only hosting --project PROJECT_ID
```

Open the HTTPS Hosting URL followed by `/events.json` and verify the
listings. Paste that full link into **Settings → Events** on iPhone.
Repeat the export and deployment after catalog updates and at least daily
for recurring events. The 15-minute cache lifetime only controls how long
an existing response may be reused. It never refreshes the source file.
No publisher or deployment schedule runs automatically.

## Quotas

Estimate monthly transfer by multiplying the file size by the number of
daily clients, downloads per client per day and days in the month. Allow
for traffic bursts. Compression can reduce actual transfer.
[Firebase Hosting quotas](https://firebase.google.com/docs/hosting/usage-quotas-pricing)
apply across the project. On Spark, exceeding the allowance can interrupt
service. Keep the project off a billing account if zero spend is required.
