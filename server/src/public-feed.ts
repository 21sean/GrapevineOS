import { nextOccurrence } from "./recurrence.js";
import { eventPreview } from "../../shared/eventPreview.js";
import type { CityEvent } from "./types.js";

// Only web-discovered listings belong on a public CDN. Never serialize the
// database row, newsletter identifiers, model notes or arbitrary ticket links.
export function publicFeed(events: CityEvent[], now: Date, tz: string) {
  return events
    .flatMap((event) => {
      if (event.promoted || event.sourceKind !== "search" || !event.sourceUrl) return [];
      const source = URL.parse(event.sourceUrl);
      if (!source || source.protocol !== "https:" || source.username || source.password) return [];
      source.search = "";
      source.hash = "";
      const { id, title, venue, description, category, lng, lat, price, free } = event;
      const { start, end } = nextOccurrence(event, now, tz);
      if (!(Date.parse(end) >= now.getTime() && Date.parse(end) >= Date.parse(start))) return [];
      return [
        {
          id,
          title,
          venue,
          description,
          category,
          lng,
          lat,
          start,
          end,
          price,
          free,
          sourceUrl: source.href,
          ...eventPreview(event.address, event.imageUrl),
        },
      ];
    })
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start) || a.id.localeCompare(b.id));
}
