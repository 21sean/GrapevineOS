import { expect, it } from "vitest";
import { publicFeed } from "../src/public-feed.js";
import type { CityEvent } from "../src/types.js";

const now = new Date("2026-12-25T12:00:00Z");
const row: CityEvent = {
  id: "market",
  title: "Market",
  description: "Food",
  venue: "Harbor",
  category: "market",
  lng: -117.1,
  lat: 32.7,
  start: "2026-12-01T19:00:00Z",
  end: "2026-12-01T20:00:00Z",
  recurrence: "FREQ=WEEKLY",
  price: "Free",
  free: true,
  tags: [],
  source: "private-source",
  sourceKind: "search",
  sourceUrl: "https://example.org/info?ref=private#private",
  promoted: false,
  ticketUrl: "https://example.org/private",
  rating: 4,
  rarity: "common",
  ratingRationale: "private",
};

it("includes street and approved artwork without leaking signed or private links", () => {
  const feed = (imageUrl: string, address = " 100 West B Street ") =>
    publicFeed([{ ...row, address, imageUrl }], now, "America/Los_Angeles")[0];
  const photo = "https://s1.ticketm.net/images/poster.jpg";
  expect(feed(photo)).toMatchObject({ address: "100 West B Street", imageUrl: photo });
  for (const invalid of [
    "https://s1.ticketm.net.evil.example/preview.png",
    "https://name@s1.ticketm.net/poster.jpg",
    "https://s1.ticketm.net:8000/cover.jpg",
    "http://s1.ticketm.net/poster.jpg",
    photo + "?token=private",
    photo + "#token",
    "not a url",
  ]) {
    expect(feed(invalid)).not.toHaveProperty("imageUrl");
  }
  expect(feed(photo, "user@example.invalid")).not.toHaveProperty("address");
});

it("exports only dated public listings with the iOS fields and clean HTTPS links", () => {
  const rows = publicFeed(
    [
      row,
      { ...row, sourceKind: "newsletter" },
      { ...row, sourceKind: "manual" },
      { ...row, sourceKind: "seed" },
      { ...row, promoted: true },
      { ...row, recurrence: undefined },
      { ...row, sourceUrl: "http://example.com" },
      { ...row, sourceUrl: "https://name@example.org" },
      { ...row, sourceUrl: undefined },
    ],
    now,
    "America/Los_Angeles",
  );
  expect(rows).toEqual([
    {
      id: "market",
      title: "Market",
      description: "Food",
      venue: "Harbor",
      category: "market",
      lng: -117.1,
      lat: 32.7,
      start: "2026-12-29T19:00:00.000Z",
      end: "2026-12-29T20:00:00.000Z",
      price: "Free",
      free: true,
      sourceUrl: "https://example.org/info",
    },
  ]);
});
