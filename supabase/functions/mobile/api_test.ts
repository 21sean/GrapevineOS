import { handle } from "./api.ts";
import { deepStrictEqual as equal } from "node:assert";

const id = "00000000-0000-4000-8000-000000000001";
const email = "reader@example.invalid";
const google = {
  provider: "google",
  identity_data: { email, email_verified: true, full_name: "Reader" },
};
const user = {
  id,
  email,
  email_confirmed_at: "2026-01-01",
  identities: [google],
  app_metadata: { provider: "google" },
};
const publishableKey = "sb_publishable_example_only_123456";
const env: Record<string, string> = {
  SUPABASE_URL: "https://example.invalid",
  SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: publishableKey }),
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: "sb_secret_example" }),
};
function bearer(method = "oauth") {
  return "Bearer a." +
    btoa(JSON.stringify({ sub: id, role: "authenticated", amr: [{ method }] })).replace(/=+$/, "") +
    ".b";
}
function run(route: string, data: Record<string, unknown> = {}, token = bearer(), method = "GET") {
  const calls: URL[] = [];
  const req = new Request("https://example.invalid/functions/v1/mobile/api/" + route, {
    method,
    headers: { Authorization: token },
  });
  const result = handle(req, (key) => env[key], (url, init) => {
    calls.push(url);
    const headers = new Headers(init.headers);
    const auth = url.pathname === "/auth/v1/user";
    equal(headers.get("apikey"), auth ? publishableKey : "sb_secret_example");
    equal(headers.get("Authorization"), auth ? token : null);
    equal(init.redirect, "error");
    const answer = data[url.pathname.split("/").pop()! + (url.searchParams.get("id") ?? "")];
    if (!answer) throw new Error("Unexpected read");
    return Promise.resolve(answer instanceof Response ? answer : Response.json(answer));
  }, new Date("2026-03-08T17:00:00Z"));
  return { calls, result };
}

Deno.test("only bootstrap is public, no writes or general proxy", async () => {
  const { result, calls } = run("mobile/auth-config", {}, "");
  const res = await result;
  equal(await res.json(), {
    service: "grapevine-events",
    supabaseUrl: env.SUPABASE_URL,
    publishableKey,
    redirectTo: "grapevine://auth/callback",
  });
  equal(calls, []);
  equal((await run("events", {}, "").result).status, 401);
  equal((await run("me", {}, "").result).status, 401);
  equal((await run("agent/chat").result).status, 404);
  equal((await run("events", {}, bearer(), "POST").result).status, 405);
});

Deno.test("rejects invalid tokens, spoofed metadata, unverified and unapproved accounts", async () => {
  equal((await run("events", { user: new Response(null, { status: 401 }) }).result).status, 401);
  for (
    const bad of [
      { ...user, identities: [], user_metadata: google.identity_data },
      { ...user, email: "other@example.invalid" },
      {
        ...user,
        identities: [{ provider: "google", identity_data: { email, email_verified: false } }],
      },
      { ...user, app_metadata: { provider: "github" } },
      { ...user, is_anonymous: true },
    ]
  ) {
    const { result, calls } = run("events", { user: bad });
    equal((await result).status, 403);
    equal(calls.length, 1);
  }
  equal((await run("me", { user }, bearer("password")).result).status, 403);
  for (const route of ["events", "me"]) {
    const { result, calls } = run(route, { user, mobile_feed_members: [] });
    equal((await result).status, 403);
    equal(calls.length, 2);
    equal(calls[1].searchParams.get("user_id"), "eq." + id);
  }
});

const member = { user, mobile_feed_members: [{ user_id: id }] };
Deno.test("only the caller profile, no upstream error data", async () => {
  const res = await run("me", member).result;
  equal(res.headers.get("cache-control"), "private, no-store");
  equal(await res.json(), { user: { id, email, name: "Reader" } });
  const outage = await run("events", {
    ...member,
    "app_settingseq.1": new Response("sensitive", { status: 500 }),
  }).result;
  equal(outage.status, 503);
  equal(await outage.json(), { error: "Service unavailable" });
});

Deno.test("pages all sources, uses city DST, filters expired and promoted rows, limits output", async () => {
  const event = {
    id: "a",
    title: "Show",
    description: "Music",
    venue: "Park",
    category: "music",
    lat: 30,
    lng: -100,
    starts_at: "2026-03-01T18:00:00Z",
    ends_at: "2026-03-01T19:00:00Z",
    recurrence: "FREQ=WEEKLY",
    promoted: false,
    price: "Free",
    is_free: true,
    source_kind: "newsletter",
    address: "Private venue",
    image_url: "https://s1.ticketm.net/images/newsletter.jpg",
    body: "private",
    ticket_url: "https://example.org/show?token=secret",
    source_url: "https://example.org/show",
  };
  const { result, calls } = run("events?occurrence=next&select=*", {
    ...member,
    "app_settingseq.1": [{ tz: "America/New_York" }],
    events: [event],
    "eventsgt.a": [
      {
        ...event,
        id: "b",
        source_kind: "search",
        address: "  100 West B Street  ",
        image_url: "https://s1.ticketm.net/images/poster.jpg",
        recurrence: null,
        starts_at: "2026-03-09T19:00:00Z",
        ends_at: "2026-03-09T20:00:00Z",
      },
      { ...event, id: "c", recurrence: "FREQ=WEEKLY;COUNT=1" },
      { ...event, id: "d", promoted: true },
    ],
    "eventsgt.d": [],
  });
  const items = await (await result).json();
  equal(items.length, 2);
  equal(items[0], {
    id: "a",
    title: "Show",
    description: "Music",
    venue: "Park",
    category: "music",
    lat: 30,
    lng: -100,
    start: "2026-03-08T17:00:00.000Z",
    end: "2026-03-08T18:00:00.000Z",
    promoted: false,
    price: "Free",
    free: true,
    sourceUrl: "https://example.org/show",
  });
  equal(items[1].id, "b");
  equal(items[1].address, "100 West B Street");
  equal(items[1].imageUrl, "https://s1.ticketm.net/images/poster.jpg");
  equal(items[1].source_kind, undefined);
  for (const field of ["address", "source_kind", "image_url"]) {
    equal(calls[3].searchParams.get("select")?.split(",").includes(field), true);
  }
  equal(calls[3].searchParams.get("select")?.includes("*"), false);
});
