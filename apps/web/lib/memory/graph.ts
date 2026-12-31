// Valine's memory: what the trader learned, kept on their device as a small graph. Notes are the
// facts ("RSI dips failed on JUP twice"); tags are the things they're about (a token, an idea like
// RSI or breakout, a habit like FOMO). A note links to its tags, and tags that share notes link to
// each other, so a question about one finds notes on its neighbours too.
//
// Reading it costs no model call: recall() is plain scoring on the device, and only the two or three
// notes that bear on the message go with it, so memory saves tokens instead of replaying old chats.
// Notes come from the trader's own words (saved through the chat), their reviewed trades and the
// strategy log. Pure: the browser feeds it, the tests feed it made-up notes.

export type NoteSource = "you" | "trade" | "backtest";

export interface MemoryNote {
  id: string;
  /** ms */
  at: number;
  /** one line, at most 200 characters */
  text: string;
  /** what the note is about: token symbols in capitals, ideas and habits in lower case */
  tags: string[];
  source: NoteSource;
}

export const MAX_NOTE_CHARS = 200;
/** Notes that go with one message. */
export const RECALL_MAX = 3;

/** Ideas and habits a note can be about, and the words that point to them. */
const IDEAS: [string, RegExp][] = [
  ["rsi", /\brsi\b/i],
  ["macd", /\bmacd\b/i],
  ["moving average", /\b(sma|ema|moving average|\d+.?day average|ma\d+)\b/i],
  ["bollinger", /\bbollinger|\bbands?\b/i],
  ["breakout", /\bbreak.?outs?|new highs?|breaks? (above|out)\b/i],
  ["dip buying", /\bdips?\b|buy(ing)? the dip|oversold|weak close/i],
  ["trend", /\btrend/i],
  ["momentum", /\bmomentum\b/i],
  ["support", /\bsupport\b/i],
  ["resistance", /\bresistance\b/i],
  ["stop", /\bstop.?loss|\bstops?\b|invalidat/i],
  ["target", /\btake.?profit|\btargets?\b/i],
  ["size", /\bsiz(e|ing)\b|position size|risk %|\brisk per\b/i],
  ["fomo", /\bfomo\b|chas(e|ed|ing)\b/i],
  ["revenge", /\brevenge\b/i],
  ["patience", /\bpatien(ce|t)\b|\bwait(ed|ing)?\b/i],
  ["news", /\bnews\b|announcement|listing/i],
  ["memecoin", /\bmeme ?coins?\b|\bmemes?\b/i],
  ["weekend", /\bweekends?\b|saturday|sunday/i],
  ["volatility", /\bvolatil/i],
  ["costs", /\bfees?\b|slippage|\bcosts?\b/i],
  ["backtest", /\bbacktest|walk.?forward/i],
];

/** Words that look like a token symbol but aren't one. */
const NOT_TOKENS = new Set(["I", "A", "RSI", "MACD", "SMA", "EMA", "USD", "ATH", "ATL", "TA", "OK", "PNL", "DCA", "FOMO", "CT", "AI", "API", "TP", "SL", "IBS", "VWAP", "MA", "AM", "PM", "UTC", "WAT"]);

/** What a piece of text is about: token symbols ($JUP, JUP) and the ideas IDEAS knows. */
export function tagsOf(text: string, known: readonly string[] = []): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/\$([A-Za-z][A-Za-z0-9]{1,9})\b/g)) out.add(m[1]!.toUpperCase());
  for (const m of text.matchAll(/\b([A-Z][A-Z0-9]{1,9})\b/g)) if (!NOT_TOKENS.has(m[1]!)) out.add(m[1]!);
  const upper = new Set(known.map((k) => k.toUpperCase()));
  for (const w of text.split(/[^A-Za-z0-9]+/)) if (w && upper.has(w.toUpperCase())) out.add(w.toUpperCase());
  for (const [tag, re] of IDEAS) if (re.test(text)) out.add(tag);
  return [...out].slice(0, 12);
}

const clip = (s: string) => (s.length > MAX_NOTE_CHARS ? `${s.slice(0, MAX_NOTE_CHARS - 1)}…` : s);

/** A note in the trader's own words (saved through the chat). Empty text gives null. */
export function noteFromText(text: string, at: number, extraTags: readonly string[] = []): MemoryNote | null {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t) return null;
  const tags = [...new Set([...tagsOf(t), ...extraTags.map((x) => (/^[a-z]/.test(x) ? x.toLowerCase() : x.toUpperCase()))])].slice(0, 12);
  return { id: `you:${at}:${t.slice(0, 24)}`, at, text: clip(t), tags, source: "you" };
}

/** What the journal teaches: each reviewed trade, with the trader's own lesson. */
export function notesFromJournal(
  journal: readonly { id: string; at: number; mode: string; side: string; symbol: string; status: string; why?: string; thesis?: string; review?: { thesis: string; followed: boolean; lesson: string; at: number } }[],
): MemoryNote[] {
  return journal
    .filter((e) => e.status === "filled" && e.review && (e.review.lesson.trim() || e.review.thesis !== "right" || !e.review.followed))
    .map((e) => {
      const r = e.review!;
      const how = `${r.thesis === "right" ? "thesis was right" : r.thesis === "early" ? "thesis was early" : "thesis was wrong"}, ${r.followed ? "followed the plan" : "broke the plan"}`;
      const lesson = r.lesson.trim() ? `. Lesson: ${r.lesson.trim()}` : "";
      const text = `${e.mode === "paper" ? "Paper" : "Live"} ${e.side} ${e.symbol}: ${how}${lesson}`;
      return { id: `trade:${e.id}`, at: r.at, text: clip(text), tags: [...new Set([e.symbol.toUpperCase(), ...tagsOf(`${e.thesis ?? ""} ${e.why ?? ""} ${r.lesson}`)])].slice(0, 12), source: "trade" as const };
    });
}

/** What the strategy log teaches: each idea tested, and what became of it. */
export function notesFromLabLog(log: readonly { key: string; at: number; token: string; name: string; fate: string; reason: string; note?: string }[]): MemoryNote[] {
  return log.map((e) => ({
    id: `lab:${e.key}`,
    at: e.at,
    text: clip(`Backtest: ${e.name} on ${e.token} ${e.fate}. ${e.reason}${e.note ? ` Note: ${e.note}` : ""}`),
    tags: [...new Set([e.token.toUpperCase(), "backtest", ...tagsOf(`${e.name} ${e.reason} ${e.note ?? ""}`)])].slice(0, 12),
    source: "backtest" as const,
  }));
}

/** The graph's edges: for each tag, the tags it shares notes with and how many. */
export function neighbours(notes: readonly MemoryNote[]): Map<string, Map<string, number>> {
  const g = new Map<string, Map<string, number>>();
  for (const n of notes)
    for (const a of n.tags)
      for (const b of n.tags) {
        if (a === b) continue;
        const row = g.get(a) ?? new Map<string, number>();
        row.set(b, (row.get(b) ?? 0) + 1);
        g.set(a, row);
      }
  return g;
}

const DAY = 86_400_000;
const SOURCE_WEIGHT: Record<NoteSource, number> = { you: 1.5, trade: 1.2, backtest: 1 };

/**
 * The notes that bear on a message, best first. A note scores for each tag it shares with the
 * message (and half for tags next to those in the graph), for its source (the trader's own words
 * count most) and for being recent. A note that shares nothing with the message is left out.
 */
export function recall(notes: readonly MemoryNote[], query: { text: string; tokens?: readonly string[] }, now: number, max = RECALL_MAX): MemoryNote[] {
  const qTags = new Set([...tagsOf(query.text, query.tokens ?? []), ...(query.tokens ?? []).map((t) => t.toUpperCase())]);
  if (!qTags.size || !notes.length) return [];
  const g = neighbours(notes);
  const near = new Map<string, number>();
  for (const t of qTags)
    for (const [n, c] of g.get(t) ?? []) if (!qTags.has(n)) near.set(n, Math.max(near.get(n) ?? 0, Math.min(1, c)));
  return notes
    .map((n) => {
      const direct = n.tags.filter((t) => qTags.has(t)).length;
      const hop = n.tags.reduce((s, t) => s + (near.get(t) ?? 0) * 0.5, 0);
      if (!direct && hop < 0.5) return { n, score: 0 };
      const age = Math.max(0, now - n.at) / DAY;
      return { n, score: (direct * 2 + hop) * SOURCE_WEIGHT[n.source] * (0.5 + 0.5 * Math.exp(-age / 45)) };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.n.at - a.n.at)
    .slice(0, max)
    .map((x) => x.n);
}

/** Keep a list of saved notes tidy: newest first, no repeats of the same words, at most `max`. */
export function addNote(list: readonly MemoryNote[], note: MemoryNote, max = 200): MemoryNote[] {
  const same = (a: string) => a.toLowerCase().replace(/\W+/g, " ").trim();
  return [note, ...list.filter((n) => same(n.text) !== same(note.text))].slice(0, max);
}
