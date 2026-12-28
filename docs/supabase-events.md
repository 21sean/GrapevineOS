# Supabase event feed for iPhone

Use `https://<project>.supabase.co/functions/v1/mobile` as the app’s server address. The Edge Function serves the shared city catalog while the extraction server is offline. New newsletter events still require the Cloudflare email worker and a running Grapevine extraction server. Web discovery also runs on the server. This function runs no model, sends no chat messages and schedules no background jobs.

## Set up a project

1. Apply the existing Grapevine migrations through `20261226181004_mobile_feed_members.sql`. The new table starts empty. Keep the existing restrictions on `events`, `app_settings` and `raw_emails`.
2. Enable Google in Supabase Auth. Register the project’s Supabase Auth callback in Google and add the exact app callback `grapevine://auth/callback` to the Supabase redirect allowlist. Preserve existing web redirects.
3. Check that the project has a default publishable key and a default secret key. Hosted functions receive both through [Supabase’s managed environment](https://supabase.com/docs/guides/functions/secrets). Only the publishable key goes to the phone.
4. Deploy `mobile` from the repository root with `supabase functions deploy mobile --project-ref <project>`. Bundle the relative imports `shared/recurrence.ts` and `shared/eventPreview.ts`. With the management API, upload both shared files, `supabase/functions/mobile/index.ts` and `supabase/functions/mobile/api.ts` using those paths, with `index.ts` as entrypoint. Set `verify_jwt = false` only for this function so the public bootstrap can run before login. The function calls Supabase Auth to validate each private request before reading membership.
5. Sign in once with Google. A new account receives HTTP 403 until an administrator verifies the intended Google identity in Supabase Auth and assigns its Auth UUID to a vacant slot. Retry sign-in after approval.

## Manage access

Use a private database administrator session. Bind the slot number and the verified Supabase Auth UUID as parameters. Keep personal details and real IDs out of repository files.

```sql
insert into public.mobile_feed_members (slot, user_id) values ($1, $2);
```

Slots are numbered 1 through 3. A duplicate slot or UUID fails. To revoke access, delete the matching row in the same trusted environment.

```sql
delete from public.mobile_feed_members where slot = $1 and user_id = $2;
```

The next private request checks membership again. Deleting the Auth account also clears its slot. Revocation cannot erase previously downloaded data. Anonymous and authenticated clients have no table access. The function’s service role can only select membership rows.

Approval applies to a Supabase account with Google as its primary provider, a verified matching Google identity and an OAuth session. The OAuth authentication method alone does not distinguish linked providers. Review linked identities before approval. Password and anonymous sessions fail. No user-editable metadata confers access.

## Check the deployment

All routes use GET and return JSON with private, no-store caching.

| Path relative to the app server | Expected result                                                                          |
| ------------------------------- | ---------------------------------------------------------------------------------------- |
| `/api/mobile/auth-config`       | Public `service` value `grapevine-events`, project URL, publishable key and app callback |
| `/api/me`                       | Only the approved caller’s ID, display name and email under `user`                       |
| `/api/events?occurrence=next`   | Array of upcoming or ongoing guide items in start order, one occurrence per event        |

Send the Supabase Auth access token as a bearer on the last two routes. Check both without a token for HTTP 401, with an unapproved account for 403 and with an approved account for 200. A dependency failure returns 503. Verify that removing a test membership denies its next read.

The event response includes all source kinds, excludes promoted rows and resolves recurrence with the city time zone. It omits raw email, source identities, model output metadata and recurrence rules. Links with credentials, query strings or fragments are omitted. The title, description, venue and price come from the shared catalog, so review extracted content there before granting access.

For web discoveries with a public source link, the response can include a street address and a photo URL from an approved image provider. The phone still supports older feeds without either field.

Run the isolated checks from the repository root. They use simulated Auth and database responses.

```sh
deno check supabase/functions/mobile/index.ts
deno test supabase/functions/mobile/api_test.ts
```
