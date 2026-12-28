import { nextOccurrence } from "../../../shared/recurrence.ts";
import { eventPreview } from "../../../shared/eventPreview.ts";

type Env = (key: string) => string | undefined;
type Fetch = (input: URL, init: RequestInit) => Promise<Response>;

function reply(status: number, body: unknown) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

// Only inspect the authentication method after Auth has validated this exact JWT.
// Membership belongs to the Supabase UUID. Require a verified Google identity on it.
function googleSession(token: string, user: AuthUser) {
  const google = user.identities?.find((identity) => identity.provider === "google")?.identity_data;
  if (
    !user.email_confirmed_at || !user.email || user.is_anonymous ||
    user.app_metadata?.provider !== "google" ||
    google?.email_verified !== true ||
    google.email?.toLowerCase() !== user.email.toLowerCase()
  ) return false;
  const payload = token.split(".")[1].replaceAll("-", "+").replaceAll("_", "/");
  const claims = JSON.parse(atob(payload));
  return claims.sub === user.id && claims.role === "authenticated" &&
    claims.amr?.some((entry: { method: string }) => entry.method === "oauth");
}

interface AuthUser {
  id: string;
  email: string;
  email_confirmed_at?: string;
  is_anonymous?: boolean;
  app_metadata?: { provider?: string };
  identities?: Array<{
    provider: string;
    identity_data?: { email_verified?: boolean; email?: string; full_name?: string };
  }>;
}

interface EventRow {
  id: string;
  title: string;
  venue: string;
  address: string | null;
  source_kind: string;
  image_url: string | null;
  description: string;
  category: string;
  lng: number;
  lat: number;
  starts_at: string;
  ends_at: string;
  recurrence: string | null;
  price: string;
  is_free: boolean;
  promoted: boolean;
  ticket_url: string | null;
  source_url: string | null;
}

function publicLink(value: string | null) {
  if (!value || !URL.canParse(value)) return;
  const url = new URL(value);
  if (
    url.protocol !== "https:" || url.username || url.password ||
    url.search || url.hash || /@|%40|unsubscribe|\/track\//i.test(url.pathname)
  ) return;
  return url.href;
}

function item(row: EventRow, now: Date, tz: string) {
  if (
    row.promoted || !row.title.trim() || !row.id ||
    !Number.isFinite(row.lng) || !Number.isFinite(row.lat) ||
    Math.abs(row.lng) > 180 || Math.abs(row.lat) > 90 ||
    !(Date.parse(row.ends_at) >= Date.parse(row.starts_at))
  ) return;
  const { start, end } = nextOccurrence(
    {
      start: row.starts_at,
      end: row.ends_at,
      recurrence: row.recurrence,
    },
    now,
    tz,
  );
  if (Date.parse(end) < now.getTime()) return;
  const sourceUrl = publicLink(row.source_url);
  return {
    id: row.id,
    title: row.title,
    venue: row.venue,
    description: row.description,
    category: row.category,
    lng: row.lng,
    lat: row.lat,
    start,
    end,
    price: row.price,
    free: row.is_free,
    promoted: false,
    ticketUrl: publicLink(row.ticket_url),
    sourceUrl,
    ...(row.source_kind === "search" && sourceUrl ? eventPreview(row.address, row.image_url) : {}),
  };
}

function database(origin: string, key: string, request: Fetch) {
  return async function read(table: string, params: Record<string, string>) {
    const url = new URL("/rest/v1/" + table, origin);
    url.search = new URLSearchParams(params).toString();
    const result = await request(url, {
      headers: { apikey: key },
      redirect: "error",
    });
    if (!result.ok) throw new Error("Catalog unavailable");
    const rows = await result.json();
    if (!Array.isArray(rows)) throw new Error("Invalid catalog");
    return rows;
  };
}

async function catalog(read: ReturnType<typeof database>, now: Date) {
  const [settings] = await read("app_settings", { select: "tz", id: "eq.1" });
  const tz = settings?.tz ?? "America/Los_Angeles";
  const events = [];
  let cursor: string | undefined;
  // Keyset pagination also works with a project row limit below our page size.
  for (;;) {
    const rows: EventRow[] = await read("events", {
      select:
        "id,title,venue,address,description,category,lng,lat,starts_at,ends_at,recurrence,price,is_free,promoted,ticket_url,source_url,source_kind,image_url",
      promoted: "eq.false",
      or: "(ends_at.gte." + now.toISOString() + ",recurrence.not.is.null)",
      order: "id.asc",
      limit: "500",
      ...(cursor === undefined ? {} : { id: "gt." + cursor }),
    });
    if (!rows.length) break;
    for (const row of rows) {
      const value = item(row, now, tz);
      if (value) events.push(value);
    }
    const last = rows[rows.length - 1].id;
    if (!last || last === cursor) throw new Error("Invalid cursor");
    cursor = last;
  }
  return events.sort((a, b) =>
    Date.parse(a.start) - Date.parse(b.start) || a.id.localeCompare(b.id)
  );
}

export async function handle(req: Request, env: Env, request: Fetch = fetch, now = new Date()) {
  const path = new URL(req.url).pathname.replace(/^\/(?:functions\/v1\/)?mobile\//, "/");
  if (req.method !== "GET") return reply(405, { error: "Read only" });
  if (!["/api/mobile/auth-config", "/api/me", "/api/events"].includes(path)) {
    return reply(404, { error: "Unknown route" });
  }
  const unavailable = () => reply(503, { error: "Service unavailable" });
  const unauthorized = () => reply(401, { error: "Sign in with Google" });
  try {
    const supabaseUrl = new URL(env("SUPABASE_URL")!).origin;
    const publishableKey = JSON.parse(env("SUPABASE_PUBLISHABLE_KEYS") ?? "{}").default;
    if (!/^sb_publishable_[\w-]{15,256}$/.test(publishableKey)) return unavailable();
    if (path === "/api/mobile/auth-config") {
      return reply(200, {
        service: "grapevine-events",
        supabaseUrl,
        publishableKey,
        redirectTo: "grapevine://auth/callback",
      });
    }
    const token = req.headers.get("Authorization")?.match(/^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i)
      ?.[1];
    if (!token) return unauthorized();
    const auth = await request(new URL("/auth/v1/user", supabaseUrl), {
      headers: { apikey: publishableKey, Authorization: "Bearer " + token },
      redirect: "error",
    });
    if (!auth.ok) return auth.status >= 500 || auth.status === 429 ? unavailable() : unauthorized();
    const user: AuthUser = await auth.json();
    if (
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(user.id) ||
      !googleSession(token, user)
    ) {
      return reply(403, { error: "Account not approved" });
    }
    const key = JSON.parse(env("SUPABASE_SECRET_KEYS") ?? "{}").default;
    if (!/^sb_secret_[\w-]+$/.test(key)) return unavailable();
    const read = database(supabaseUrl, key, request);
    const members = await read("mobile_feed_members", {
      select: "user_id",
      user_id: "eq." + user.id,
    });
    if (members.length !== 1 || members[0].user_id !== user.id) {
      return reply(403, { error: "Account not approved" });
    }
    if (path === "/api/me") {
      const name = user.identities?.find((i) =>
        i.provider === "google"
      )?.identity_data?.full_name ?? "";
      return reply(200, { user: { id: user.id, name, email: user.email } });
    }
    return reply(200, await catalog(read, now));
  } catch {
    return unavailable();
  }
}
