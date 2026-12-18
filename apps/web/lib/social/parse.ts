// Feed parsing for the attention sources: RSS <item> and Atom <entry>, no dependencies. Pure.
import type { Post, SourceKind } from "./model.ts";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/<\/?[a-z][^>]*>/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tag(block: string, name: string): string | undefined {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i").exec(block);
  return m ? m[1] : undefined;
}

/** Posts from an RSS or Atom document. Items without a title, link or date are skipped. */
export function parseFeed(xml: string, source: SourceKind, outlet: string, max = 40): Post[] {
  const blocks = xml.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) ?? [];
  const out: Post[] = [];
  for (const b of blocks.slice(0, max)) {
    const title = decode(tag(b, "title") ?? "");
    const atomLink = /<link[^>]*href="([^"]+)"/i.exec(b)?.[1];
    const url = decode(tag(b, "link") ?? "") || atomLink || "";
    const date = decode(tag(b, "pubDate") ?? tag(b, "published") ?? tag(b, "updated") ?? "");
    const at = Date.parse(date);
    if (!title || !url || !Number.isFinite(at)) continue;
    const text = decode(tag(b, "description") ?? tag(b, "content") ?? tag(b, "summary") ?? "").slice(0, 600);
    const author = decode(tag(b, "dc:creator") ?? tag(b, "name") ?? "") || undefined;
    out.push({ id: `${outlet}:${url}`, source, outlet, title, text, url: url.split("?utm_")[0]!, author, at });
  }
  return out;
}
