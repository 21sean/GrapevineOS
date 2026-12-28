// The public snapshot and the approved-member feed use the same short list
// of public artwork providers as the iOS thumbnail loader. Never forward
// newsletter image URLs, signed query strings or arbitrary tracking pixels.
const artworkHosts = new Set([
  "images.bandsintown.com",
  "photos.bandsintown.com",
  "s1.ticketm.net",
  "media.ticketmaster.com",
  "images.sk-static.com",
  "images.squarespace-cdn.com",
  "upload.wikimedia.org",
  "i.scdn.co",
  "i1.sndcdn.com",
  "images.axs.com",
  "aegwebprod.blob.core.windows.net",
  "www.concertarchives.org",
]);

export function eventPreview(address?: string | null, imageUrl?: string | null) {
  const fields: { address?: string; imageUrl?: string } = {};
  const street = address?.trim();
  if (street && street.length <= 300 && !street.includes("@") && !street.includes("://")) {
    fields.address = street;
  }
  if (!imageUrl || imageUrl.length > 2048 || !URL.canParse(imageUrl)) return fields;
  const url = new URL(imageUrl);
  if (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.port &&
    !url.search &&
    !url.hash &&
    artworkHosts.has(url.hostname) &&
    (url.hostname !== "www.concertarchives.org" || url.pathname.startsWith("/image_uploads/")) &&
    !/@|%40|unsubscribe|\/track\//i.test(url.pathname)
  )
    fields.imageUrl = url.href;
  return fields;
}
