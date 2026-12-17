"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { relevance, type FearGreed, type Profile, type Topic } from "@/lib/social/model";
import type { Brief } from "@/lib/social/brief";
import type { Social } from "@/lib/social/sources";
import { useProfile, useSocial } from "@/lib/social/store";
import { parseSymbol } from "@/lib/terminal/model";
import { useTerminal } from "@/lib/terminal/store";
import { ask } from "../Chat";

const REFRESH_MS = 5 * 60_000;
/** A topic's brief loads after it has been this long in view, and counts as read after READ_MS. */
const BRIEF_DWELL_MS = 700;
const READ_MS = 4_000;

/* Briefs: one request at a time, cached per topic and snapshot, so scrolling fast doesn't fan out. */
type BriefState = { brief?: Brief; error?: string; loading?: boolean };
const briefs = new Map<string, BriefState>();
const listeners = new Set<() => void>();
let queue: { key: string; topicId: string; profile: Profile }[] = [];
let running = 0;
const PARALLEL = 2;

function requestBrief(key: string, topicId: string, profile: Profile) {
  const s = briefs.get(key);
  if (s?.brief || s?.loading) return;
  briefs.set(key, { loading: true });
  queue.push({ key, topicId, profile });
  void pump();
}

async function pump() {
  if (running >= PARALLEL) return;
  running += 1;
  while (queue.length) {
    const job = queue.shift()!;
    try {
      const res = await fetch("/api/social/brief", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ topicId: job.topicId, profile: job.profile }),
      });
      const data = (await res.json()) as Brief & { error?: string };
      briefs.set(job.key, res.ok && !data.error ? { brief: data } : { error: data.error ?? `HTTP ${res.status}` });
    } catch (e) {
      briefs.set(job.key, { error: e instanceof Error ? e.message : "Brief unavailable" });
    }
    listeners.forEach((l) => l());
  }
  running -= 1;
}

function useBrief(key: string): BriefState {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return briefs.get(key) ?? {};
}

/**
 * The attention feed: what crypto media and search are fixated on, as topics with a 24h attention
 * graph, set against Fear & Greed. Scroll and each topic briefs itself for you: what's happening,
 * why it matters to how you trade, how far to trust it, and options sized from your own habits.
 */
export function Attention() {
  const [social, setSocial] = useState<Social | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const profile = useProfile();
  const muted = useSocial((s) => s.muted);
  const unmuteAll = useSocial((s) => s.unmuteAll);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/social");
      const data = (await res.json()) as Social & { error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      setSocial(data);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Attention feed unavailable");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  // Ranked by attention, lifted by how much each topic touches this trader.
  const topics = useMemo(() => {
    if (!social) return [];
    return social.topics
      .filter((t) => !muted.includes(t.id))
      .map((t) => ({ t, rel: relevance(t, profile) }))
      .sort((a, b) => b.t.attention * (1 + 1.5 * b.rel.score) - a.t.attention * (1 + 1.5 * a.rel.score));
  }, [social, muted, profile]);

  const okSources = social?.sources.filter((s) => s.ok).length ?? 0;

  return (
    <div className="attention">
      <div className="feed-head">
        <span className="label" title={social?.sources.map((s) => `${s.ok ? "✓" : "✗"} ${s.name}${s.note ? ` (${s.note})` : ""}`).join("\n")}>
          {social ? `${okSources}/${social.sources.length} sources · ${new Date(social.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "Loading"}
        </span>
        <button type="button" className="link" onClick={() => void load()} disabled={loading}>
          Refresh
        </button>
        {muted.length > 0 && (
          <button type="button" className="link" onClick={unmuteAll}>
            Show {muted.length} hidden
          </button>
        )}
      </div>
      {error && !social && <p className="empty">Couldn&rsquo;t load the attention feed ({error}).</p>}
      {social?.fearGreed && <Gauge fng={social.fearGreed} />}
      {social && social.trending.length > 0 && (
        <div className="att-trending">
          <span className="label">Most searched</span>
          {social.trending.slice(0, 10).map((t) => (
            <button key={t.symbol} type="button" className="chip" title={`${t.name} · #${t.rank} on CoinGecko`} onClick={() => ask(`Tell me about ${t.symbol} (${t.name}): why is it trending?`)}>
              {t.symbol}
              {t.change24h !== null && <span className={t.change24h >= 0 ? "up" : "down"}> {t.change24h >= 0 ? "+" : ""}{t.change24h.toFixed(0)}%</span>}
            </button>
          ))}
        </div>
      )}
      <ol className="att-topics">
        {social &&
          topics.map(({ t, rel }) => (
            <TopicCard key={t.id} topic={t} snapshot={social.at} markets={social.markets} profile={profile} forYou={rel.score >= 0.3} />
          ))}
      </ol>
      {social && topics.length === 0 && <p className="empty">Nothing CT is fixated on right now, or every source is down.</p>}
      <p className="fine muted">
        From crypto news, CoinGecko searches and Fear &amp; Greed. People are those named in coverage, not their own posts: X needs a
        paid key. Confidence comes from the evidence, never the model.
      </p>
    </div>
  );
}

function Gauge({ fng }: { fng: FearGreed }) {
  const week = fng.history.at(-8)?.value;
  const hue = Math.round((fng.value / 100) * 120); // 0 red … 120 green
  return (
    <div className="att-gauge">
      <div className="att-gauge-num" style={{ color: `hsl(${hue} 65% 58%)` }}>
        {fng.value}
      </div>
      <div className="att-gauge-body">
        <div className="att-gauge-label">
          <strong>{fng.label}</strong>
          <span className="muted"> · Fear &amp; Greed{week !== undefined ? ` · ${week} a week ago` : ""}</span>
        </div>
        <div className="att-gauge-bar">
          <span style={{ left: `${fng.value}%` }} />
        </div>
        <Spark values={fng.history.map((h) => h.value)} max={100} height={22} line />
      </div>
    </div>
  );
}

function Spark({ values, max, height = 18, line = false }: { values: number[]; max?: number; height?: number; line?: boolean }) {
  const top = max ?? Math.max(1, ...values);
  const w = 100;
  if (line) {
    const pts = values.map((v, i) => `${(i / Math.max(1, values.length - 1)) * w},${height - (v / top) * (height - 2) - 1}`).join(" ");
    return (
      <svg className="spark" viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" aria-hidden>
        <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
      </svg>
    );
  }
  const bw = w / values.length;
  return (
    <svg className="spark bars" viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" aria-hidden>
      {values.map((v, i) => {
        const h = v > 0 ? Math.max(1.5, (v / top) * height) : 0.6;
        return <rect key={i} x={i * bw + 0.4} y={height - h} width={bw - 0.8} height={h} className={i >= values.length - 6 ? "recent" : ""} />;
      })}
    </svg>
  );
}

function TopicCard({
  topic,
  snapshot,
  markets,
  profile,
  forYou,
}: {
  topic: Topic;
  snapshot: string;
  markets: Social["markets"];
  profile: Profile;
  forYou: boolean;
}) {
  const ref = useRef<HTMLLIElement>(null);
  const key = `${topic.id}|${snapshot}|${profile.trades}|${profile.typicalUsd}|${profile.maxTradeUsd}|${profile.paper}`;
  const state = useBrief(key);
  const addRead = useSocial((s) => s.addRead);
  const mute = useSocial((s) => s.mute);
  const [open, setOpen] = useState(false);
  const profileRef = useRef(profile);
  profileRef.current = profile;

  // In view for a moment: fetch the brief. In view for a few seconds: it counts as read.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let briefT: ReturnType<typeof setTimeout> | undefined;
    let readT: ReturnType<typeof setTimeout> | undefined;
    let counted = false;
    const io = new IntersectionObserver(
      ([e]) => {
        clearTimeout(briefT);
        clearTimeout(readT);
        if (!e?.isIntersecting) return;
        briefT = setTimeout(() => {
          setOpen(true);
          requestBrief(key, topic.id, profileRef.current);
        }, BRIEF_DWELL_MS);
        readT = setTimeout(() => {
          if (!counted) addRead(topic.id);
          counted = true;
        }, READ_MS);
      },
      { threshold: 0.55 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      clearTimeout(briefT);
      clearTimeout(readT);
    };
  }, [key, topic.id, addRead]);

  const mom = topic.momentum;
  const b = state.brief;
  const chart = (sym: string) => {
    const s = parseSymbol(sym);
    if (!s) return;
    const t = useTerminal.getState();
    t.showToken(t.activePane, s);
  };

  return (
    <li ref={ref} className={`att-topic${forYou ? " mine" : ""}`}>
      <div className="att-row">
        <strong className="att-label">{topic.label}</strong>
        {forYou && <span className="chip hot">for you</span>}
        {mom !== null && (
          <span className={`att-mom ${mom >= 1.3 ? "up" : mom < 0.7 ? "down" : "muted"}`} title="Attention, last 6h vs the 18h before">
            {mom >= 1.3 ? "▲ heating" : mom < 0.7 ? "▼ cooling" : "■ steady"}
          </span>
        )}
        {topic.searchRank !== null && <span className="chip">#{topic.searchRank} searched</span>}
        <button type="button" className="link att-hide" onClick={() => mute(topic.id)} title="Hide this topic">
          hide
        </button>
      </div>
      <div className="att-row">
        <Spark values={topic.series} />
        <span className="muted num att-meta">
          {topic.posts.length} stories · {topic.outlets.length || "no"} outlet{topic.outlets.length === 1 ? "" : "s"}
        </span>
      </div>
      {(topic.tokens.length > 0 || topic.voices.length > 0) && (
        <div className="att-row att-tags">
          {topic.tokens.map((t) => (
            <button key={t} type="button" className="chip" onClick={() => chart(t)} title={`Chart ${t}`}>
              ${t}
              {markets[t]?.change24h != null && (
                <span className={markets[t]!.change24h! >= 0 ? "up" : "down"}>
                  {" "}
                  {markets[t]!.change24h! >= 0 ? "+" : ""}
                  {markets[t]!.change24h!.toFixed(1)}%
                </span>
              )}
            </button>
          ))}
          {topic.voices.map((v) => (
            <span key={v.name} className="chip voice" title={`${v.role}: named in coverage`}>
              {v.name}
            </span>
          ))}
        </div>
      )}

      {open && (
        <div className="att-brief">
          {state.loading && <p className="muted att-loading">Jev is reading the coverage…</p>}
          {state.error && (
            <p className="order-error">
              Brief unavailable ({state.error}).{" "}
              <button type="button" className="link" onClick={() => (briefs.delete(key), requestBrief(key, topic.id, profile))}>
                Retry
              </button>
            </p>
          )}
          {b && (
            <>
              <p className="att-headline">{b.headline}</p>
              <p>{b.happening}</p>
              <p className="att-foryou">
                <span className="label">For you</span> {b.forYou}
              </p>
              <div className="att-conf">
                <span className={`conf ${b.confidence.level}`}>{b.confidence.level} confidence</span>
                <span className="muted">{b.confidence.reasons.join(" · ")}</span>
              </div>
              <div className="att-options">
                {b.options.map((o) =>
                  o.prompt ? (
                    <button key={o.label} type="button" className={`att-option ${o.kind}`} onClick={() => ask(o.prompt)} title={o.detail}>
                      <strong>{o.label}</strong>
                      <span className="muted">{o.detail}</span>
                    </button>
                  ) : (
                    <div key={o.label} className="att-option wait">
                      <strong>{o.label}</strong>
                      <span className="muted">{o.detail}</span>
                    </div>
                  ),
                )}
              </div>
              <p className="att-wrong">
                <span className="label">What would prove this wrong</span> {b.wrongIf}
              </p>
              {topic.posts.length > 0 && (
                <ul className="att-sources">
                  {topic.posts.slice(0, 4).map((p) => (
                    <li key={p.id}>
                      <a href={p.url} target="_blank" rel="noopener noreferrer">
                        {p.title}
                      </a>{" "}
                      <span className="muted">
                        {p.outlet} · {ago(p.at)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <small className="model">
                {b.model === "facts only" ? "Facts only: the models are busy. " : b.model}
                {b.model === "facts only" && (
                  <button type="button" className="link" onClick={() => (briefs.delete(key), requestBrief(key, topic.id, profile))}>
                    Retry
                  </button>
                )}
                {b.sentiment ? ` · market ${b.sentiment}` : ""}
              </small>
            </>
          )}
        </div>
      )}
    </li>
  );
}

function ago(ms: number): string {
  const m = Math.max(1, Math.round((Date.now() - ms) / 60_000));
  return m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`;
}
