import "dotenv/config";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { publicFeed } from "../src/public-feed.js";
import { store } from "../src/store.js";

const now = new Date();
const events = await store.events({ upcomingOnly: true, now });
const { tz } = await store.settings();
const listings = publicFeed(events, now, tz);
const json = Buffer.from(JSON.stringify(listings));
if (!listings.length || json.length >= 15_000_000) {
  throw new Error("Empty or oversized iOS feed. Check the catalog before replacing the snapshot.");
}
const folder = new URL("../hosting/public/", import.meta.url);
await mkdir(folder, { recursive: true });
const staging = new URL("../events.tmp", folder);
await writeFile(staging, json);
await rename(staging, new URL("events.json", folder));
console.log(
  `${listings.length} of ${events.length} upcoming listings. ${json.length} bytes, ` +
    `${gzipSync(json).length} gzip bytes. Review server/hosting/public/events.json before publishing.`,
);
