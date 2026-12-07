import { isSafeHttpUrl } from "../shared/format.js";
import type { PodcastMeta, Sermon } from "../shared/schemas.js";

export const DEFAULT_FEED_SELF_URL =
  "https://followers-sermon-manager.vercel.app/api/feed";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

// Strip characters disallowed in XML 1.0 (control chars except TAB/LF/CR and non-characters).
const INVALID_XML_1_0_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;

export function escapeXml(str: string): string {
  return str
    .replace(INVALID_XML_1_0_CHARS, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function formatRfc2822(dateInput: Date | string): string | null {
  const date = typeof dateInput === "string" ? new Date(dateInput) : dateInput;
  if (!Number.isFinite(date.getTime())) {
    return null;
  }

  const day = DAYS[date.getUTCDay()];
  const dateNum = String(date.getUTCDate()).padStart(2, "0");
  const month = MONTHS[date.getUTCMonth()];
  const year = date.getUTCFullYear();
  const hours = String(date.getUTCHours()).padStart(2, "0");
  const minutes = String(date.getUTCMinutes()).padStart(2, "0");
  const seconds = String(date.getUTCSeconds()).padStart(2, "0");

  return `${day}, ${dateNum} ${month} ${year} ${hours}:${minutes}:${seconds} GMT`;
}

function defaultFeedSelfUrl(): string {
  const envUrl = process.env.FEED_SELF_URL?.trim() ?? "";
  return envUrl && isSafeHttpUrl(envUrl) ? envUrl : DEFAULT_FEED_SELF_URL;
}

export function generateRssFeed(
  sermons: ReadonlyArray<Sermon>,
  meta: PodcastMeta,
  selfUrl: string = defaultFeedSelfUrl(),
): string {
  const items = sermons
    .map((sermon) => {
      const pubDate =
        formatRfc2822(sermon.date) ?? formatRfc2822(sermon.createdAt);
      const pubDateXml = pubDate ? `      <pubDate>${pubDate}</pubDate>\n` : "";

      const keywords = sermon.keywords?.filter((tag) => tag.trim().length > 0);
      const keywordsXml =
        keywords && keywords.length > 0
          ? `      <itunes:keywords>${escapeXml(keywords.join(","))}</itunes:keywords>\n`
          : "";

      return `    <item>
      <title>${escapeXml(sermon.title)}</title>
      <description>${escapeXml(sermon.description)}</description>
      <enclosure url="${escapeXml(sermon.audioUrl)}"
                 length="${sermon.audioFileSize}"
                 type="audio/mpeg"/>
      <guid isPermaLink="false">${escapeXml(sermon.id)}</guid>
${pubDateXml}      <itunes:author>${escapeXml(sermon.speaker)}</itunes:author>
      <itunes:duration>${sermon.durationSeconds}</itunes:duration>
      <itunes:explicit>false</itunes:explicit>
${keywordsXml}    </item>`;
    })
    .join("\n");

  const subcategory = meta.subcategory?.trim();
  const categoryXml = subcategory
    ? `    <itunes:category text="${escapeXml(meta.category)}">
      <itunes:category text="${escapeXml(subcategory)}"/>
    </itunes:category>`
    : `    <itunes:category text="${escapeXml(meta.category)}"/>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"
     xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"
     xmlns:content="http://purl.org/rss/1.0/modules/content/"
     xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(meta.title)}</title>
    <link>${escapeXml(meta.link)}</link>
    <language>${escapeXml(meta.language)}</language>
    <description>${escapeXml(meta.description)}</description>
    <itunes:type>episodic</itunes:type>
    <itunes:author>${escapeXml(meta.author)}</itunes:author>
    <itunes:owner>
      <itunes:name>${escapeXml(meta.author)}</itunes:name>
      <itunes:email>${escapeXml(meta.email)}</itunes:email>
    </itunes:owner>
    <itunes:image href="${escapeXml(meta.imageUrl)}"/>
${categoryXml}
    <itunes:explicit>false</itunes:explicit>
    <atom:link href="${escapeXml(selfUrl)}" rel="self" type="application/rss+xml"/>
${items}
  </channel>
</rss>`;
}
