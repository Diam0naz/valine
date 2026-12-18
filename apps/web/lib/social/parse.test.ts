import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFeed } from "./parse.ts";

test("RSS with CDATA and entities, Atom with href links", () => {
  const rss = `<rss><channel><item><title><![CDATA[Bitcoin &amp; $SOL rally]]></title>
    <link>https://x.test/a?utm_source=rss</link><pubDate>Thu, 17 Dec 2026 10:51:54 +0000</pubDate>
    <description><![CDATA[<p>Prices <b>up</b> &#39;big&#39;</p>]]></description><dc:creator>Jane</dc:creator></item>
    <item><title>no date</title><link>https://x.test/b</link></item></channel></rss>`;
  const [a, ...rest] = parseFeed(rss, "news", "Test");
  assert.equal(rest.length, 0);
  assert.equal(a!.title, "Bitcoin & $SOL rally");
  assert.equal(a!.text, "Prices up 'big'");
  assert.equal(a!.url, "https://x.test/a");
  assert.equal(a!.author, "Jane");
  const atom = `<feed><entry><title>BONK to the moon</title><link href="https://reddit.test/r/x/1"/>
    <updated>2026-12-17T11:00:00+00:00</updated><content type="html">&lt;p&gt;wen&lt;/p&gt;</content><author><name>/u/degen</name></author></entry></feed>`;
  const [b] = parseFeed(atom, "reddit", "r/x");
  assert.equal(b!.url, "https://reddit.test/r/x/1");
  assert.equal(b!.author, "/u/degen");
  assert.equal(b!.text, "wen");
  assert.equal(b!.at, Date.parse("2026-12-17T11:00:00Z"));
});
