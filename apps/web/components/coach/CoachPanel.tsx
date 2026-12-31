"use client";

import { cachedJson } from "@/lib/offline/fetch";
import { useEffect, useMemo, useState } from "react";
import { analyzeCandles, roundPrice } from "@/lib/chart/analysis";
import { CALLS, compareReads, scoreProcess, type CallId, type Comparison, type MyRead } from "@/lib/coach/process";
import { LESSONS, type LessonState } from "@/lib/coach/lessons";
import { todaysContext, useCoach } from "@/lib/coach/store";
import { isExit } from "@/lib/portfolio/model";
import { useSocial } from "@/lib/social/store";
import { useLab } from "@/lib/lab/store";
import { notesFromJournal, notesFromLabLog } from "@/lib/memory/graph";
import { useMemory } from "@/lib/memory/store";
import { useRecord } from "@/lib/pulse/record-store";
import { vsHold, type VsHold } from "@/lib/coach/vs-hold";
import { useWatchers } from "../watchers";
import { AGENT_COLOR, chartKey, LAYOUT_PANES, type AgentDrawing } from "@/lib/terminal/model";
import { useTerminal } from "@/lib/terminal/store";
import { paneFeeds } from "../chart/ChartWindow";
import { ask } from "../Chat";
import { useTrading } from "../trading";

const CALL_TITLE = Object.fromEntries(CALLS.map((c) => [c.id, c.title])) as Record<CallId, string>;

/**
 * The coach: the 20% process defined, how well you keep to it, a drill to train your eye, and a
 * learning path done on the live terminal. Valine does the 80% (data, analysis, math, execution,
 * monitoring); this is where you learn to own the rest.
 */
export function CoachPanel() {
  const { journal } = useTrading();
  const coach = useCoach();
  const panes = useTerminal((s) => s.panes);
  const layout = useTerminal((s) => s.layout);
  const drawings = useTerminal((s) => s.drawings);
  const reads = useSocial((s) => s.reads);
  const labRuns = useLab((s) => s.runs);
  const recordsSettled = useRecord((s) => s.settled.length);
  const [open, setOpen] = useState<string | null>(null);
  const score = scoreProcess(journal, Date.now());

  const state: LessonState = useMemo(() => {
    const visible = panes.slice(0, LAYOUT_PANES[layout]);
    const filled = journal.filter((e) => e.status === "filled");
    return {
      panes: visible.map((p) => ({ symbol: p.symbol, timeframe: p.timeframe })),
      myLevels: Object.values(drawings).flat().filter((d) => d.author === "you" && d.tool === "hline").length,
      drills: coach.drills.length,
      contextToday: todaysContext(coach.context) !== null,
      plannedTrades: filled.filter((e) => e.side === "buy" && e.coach).length,
      exits: filled.filter((e) => isExit(e.input.mint, e.output.mint)).length,
      reviews: journal.filter((e) => e.review).length,
      topicsRead: Object.keys(reads).length,
      labRuns: labRuns.length,
      labRules: new Set(labRuns.map((r) => r.rule)).size,
      labCostTested: labRuns.some((r) => r.costMultiplier > 1),
      recordsSettled,
      buysScored: filled.filter((e) => e.side === "buy" && e.entryPrice).length,
    };
  }, [panes, layout, drawings, coach.drills.length, coach.context, journal, reads, labRuns, recordsSettled]);
  const doneCount = LESSONS.filter((l) => l.check(state)).length;

  return (
    <div className="coach">
      <section>
        <div className="coach-title">
          <strong>The 80/20 split</strong>
          <span className="muted">Valine does the 80%. These five calls are yours, on every trade, in order.</span>
        </div>
        <ol className="coach-process">
          {CALLS.map((c) => (
            <li key={c.id}>
              <span className="coach-n">{c.n}</span>
              <div>
                <strong>{c.title}</strong> <span className="muted">· {c.question}</span>
                <p>
                  <span className="label">You</span> {c.you}
                </p>
                <p className="muted">
                  <span className="label">Valine</span> {c.app}
                </p>
                <p className="coach-rule">{c.rule}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section>
        <div className="coach-title">
          <strong>Your process</strong>
          <span className="muted">
            {score.trades ? `last ${score.trades} buys · overall ${score.overall}% · streak ${score.streak}` : "no trades yet: place a paper buy with your calls"}
          </span>
        </div>
        {score.trades > 0 && (
          <ul className="coach-score">
            {CALLS.map((c) => (
              <li key={c.id}>
                <span>{c.title}</span>
                <span className="pf-bar">
                  <span className="pf-bar-fill" style={{ width: `${score.byCall[c.id]}%` }} />
                </span>
                <span className="num">{score.byCall[c.id]}%</span>
              </li>
            ))}
          </ul>
        )}
        {score.focus && score.trades > 0 && (
          <p className="coach-focus">
            Work on <strong>{CALL_TITLE[score.focus]}</strong>: {CALLS.find((c) => c.id === score.focus)!.rule}
          </p>
        )}
      </section>

      <Drill />

      <VsHoldSection />

      <section>
        <div className="coach-title">
          <strong>Learn by doing</strong>
          <span className="muted">
            {doneCount}/{LESSONS.length} done · each completes when you do the task in the app
          </span>
        </div>
        <ol className="coach-lessons">
          {LESSONS.map((l, i) => {
            const done = l.check(state);
            return (
              <li key={l.id} className={done ? "done" : ""}>
                <button type="button" className="coach-lesson-head" onClick={() => setOpen(open === l.id ? null : l.id)}>
                  <span className="coach-tick">{done ? "✓" : i + 1}</span>
                  <span>{l.title}</span>
                  {l.call && <span className="chip">call: {CALL_TITLE[l.call]}</span>}
                </button>
                {open === l.id && (
                  <div className="coach-lesson-body">
                    {l.teach.map((t) => (
                      <p key={t}>{t}</p>
                    ))}
                    <p className="coach-task">
                      <span className="label">Your task</span> {l.task}
                    </p>
                    <button type="button" className="tool-button" onClick={() => ask(l.explain)}>
                      Explain more
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </section>

      <MemorySection />
      <section className="coach-settings">
        <label>
          <input type="checkbox" checked={coach.enabled} onChange={(e) => coach.setEnabled(e.target.checked)} /> Coach mode: order cards ask for
          your calls before Confirm
        </label>
        <label>
          Default risk per trade{" "}
          <input type="number" min={0.1} max={5} step={0.1} value={coach.riskPct} onChange={(e) => coach.setRiskPct(Number(e.target.value) || 1)} />%
        </label>
        <label>
          Paper account size $
          <input type="number" min={10} step={10} value={coach.paperAccountUsd} onChange={(e) => coach.setPaperAccountUsd(Number(e.target.value) || 1000)} />
        </label>
      </section>
    </div>
  );
}

/** Call it first: your read of the active chart, then the app's, compared. */
function Drill() {
  const activePane = useTerminal((s) => s.activePane);
  const pane = useTerminal((s) => s.panes[s.activePane]);
  const drawings = useTerminal((s) => s.drawings);
  const addDrill = useCoach((s) => s.addDrill);
  const [bias, setBias] = useState<MyRead["bias"] | null>(null);
  const [typed, setTyped] = useState("");
  const [result, setResult] = useState<(Comparison & { app: { supports: number[]; resistances: number[] } }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!pane) return null;
  const key = chartKey(pane.symbol);
  const myLines = (drawings[key] ?? []).filter((d) => d.author === "you" && d.tool === "hline").map((d) => d.points[0]!.price);
  const typedLevels = typed.split(/[\s,]+/).map(Number).filter((n) => n > 0);

  function reveal() {
    setError(null);
    const candles = paneFeeds().get(activePane)?.candles ?? [];
    if (candles.length < 30) return setError("The chart is still loading (the drill needs 30 candles). Try again in a moment.");
    try {
      const a = analyzeCandles(candles);
      const near = (ls: { price: number; touches: number }[]) => ls.slice(0, 3).map((l) => roundPrice(l.price));
      const levels = [...myLines, ...typedLevels];
      const app = { trend: a.trend, supports: near(a.supports), resistances: near(a.resistances), last: a.last, atrPct: a.atrPct };
      const c = compareReads({ bias: bias!, supports: levels.filter((p) => p < a.last), resistances: levels.filter((p) => p >= a.last) }, app);
      setResult({ ...c, app });
      addDrill({ at: Date.now(), symbol: pane!.symbol, timeframe: pane!.timeframe, score: c.score });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't read this chart.");
    }
  }

  function showApp() {
    if (!result) return;
    const last = paneFeeds().get(activePane)?.candles.at(-1)?.time ?? Math.floor(Date.now() / 1000);
    const mk = (price: number, kind: string): AgentDrawing => ({
      id: `drill-${kind}-${price}`,
      tool: "hline",
      points: [{ time: last, price }],
      color: AGENT_COLOR,
      width: 1,
      dash: "dashed",
      text: `app ${kind}`,
      author: "agent",
    });
    useTerminal.getState().apply([
      { type: "draw", pane: activePane, drawings: [...result.app.supports.map((p) => mk(p, "support")), ...result.app.resistances.map((p) => mk(p, "resistance"))] },
    ]);
  }

  return (
    <section>
      <div className="coach-title">
        <strong>Drill: call it first</strong>
        <span className="muted">
          {pane.symbol} {pane.timeframe} (the active chart)
        </span>
      </div>
      {!result ? (
        <div className="coach-drill">
          <span className="coach-q">1. Your trend read</span>
          <span className="coach-seg">
            {(["up", "down", "sideways"] as const).map((b) => (
              <button key={b} type="button" className={bias === b ? "on" : ""} onClick={() => setBias(b)}>
                {b}
              </button>
            ))}
          </span>
          <span className="coach-q">2. Your levels</span>
          <span className="muted">
            {myLines.length ? `${myLines.length} line${myLines.length > 1 ? "s" : ""} you drew on ${pane.symbol}` : "draw horizontal lines on the chart, or type prices"}
          </span>
          <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="e.g. 54.5, 57.2" />
          <button type="button" className="tool-button" disabled={!bias || myLines.length + typedLevels.length === 0} onClick={reveal}>
            Reveal the app&rsquo;s read
          </button>
          {error && <p className="order-error">{error}</p>}
        </div>
      ) : (
        <div className="coach-drill-result">
          <p>
            <strong className="num">{result.score}/100</strong> · {result.bias.text}
          </p>
          <ul>
            {result.levels.map((l) => (
              <li key={`${l.kind}${l.price}`} className={l.matched !== null ? "up" : "muted"}>
                {l.matched !== null ? "✓" : "·"} your {l.kind} {l.price}
                {l.matched !== null ? ` matches ${l.matched}` : " is not one the app sees"}
              </li>
            ))}
            {result.missed.map((m) => (
              <li key={`m${m.kind}${m.price}`} className="warn">
                missed: {m.kind} near {m.price}
              </li>
            ))}
          </ul>
          {result.tips.map((t) => (
            <p key={t} className="coach-rule">
              {t}
            </p>
          ))}
          <div className="order-actions">
            <button type="button" className="tool-button" onClick={showApp}>
              Show the app&rsquo;s levels
            </button>
            <button type="button" className="tool-button" onClick={() => ask(`I read ${pane.symbol} ${pane.timeframe} as ${bias}; the app reads ${result.bias.text} Explain the difference using this chart.`)}>
              Why the difference?
            </button>
            <button
              type="button"
              className="link"
              onClick={() => {
                setResult(null);
                setBias(null);
              }}
            >
              Again
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/** "You vs holding SOL": each paper or live buy against holding SOL over the same span. */
function VsHoldSection() {
  const { journal, settings } = useTrading();
  const { marks } = useWatchers();
  const [r, setR] = useState<VsHold | null | "loading">("loading");
  const mode = settings.paper ? "paper" : "live";
  const buys = journal.filter((e) => e.status === "filled" && e.mode === mode && e.side === "buy" && e.entryPrice);
  const key = buys.map((b) => b.id).join(",") + Object.keys(marks).length;
  useEffect(() => {
    if (!buys.length) return setR(null);
    let live = true;
    cachedJson<{ bars?: { time: number; close: number }[] }>("/api/lab/bars?token=SOL", { source: "Coach" })
      .then(async ({ data: d }) => {
        const p = await cachedJson<{ prices?: Record<string, number> }>("/api/prices?mints=So11111111111111111111111111111111111111112", { source: "Prices" })
          .then((x) => x.data)
          .catch(() => ({}) as { prices?: Record<string, number> });
        const solNow = p.prices?.So11111111111111111111111111111111111111112 ?? d.bars?.at(-1)?.close ?? 0;
        if (live) setR(d.bars && solNow ? vsHold(buys, marks, d.bars, solNow) : null);
      })
      .catch(() => live && setR(null));
    return () => {
      live = false;
    };
    // the key captures the buys and prices that matter
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const pct = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;
  return (
    <section>
      <div className="coach-title">
        <strong>You vs holding SOL</strong>
        <span className="muted">each {mode} buy since entry, against SOL over the same days</span>
      </div>
      {r === "loading" ? (
        <p className="muted">Comparing…</p>
      ) : !r ? (
        <p className="muted">Make a few buys (paper is fine) and they&rsquo;ll be scored here against simply holding SOL.</p>
      ) : (
        <p className="coach-focus">
          Your {r.trades} buys: <strong className={r.mine >= 0 ? "up" : "down"}>{pct(r.mine)}</strong> on average. Holding SOL over the same days:{" "}
          <strong className={r.hold >= 0 ? "up" : "down"}>{pct(r.hold)}</strong>. {r.beat} of {r.trades} beat it.{" "}
          {r.mine > r.hold ? "So far your picks add something over holding." : "So far, holding SOL would have done better: worth knowing before you size up."}
        </p>
      )}
    </section>
  );
}

/**
 * What Valine remembers, on this device only: notes you asked the chat to keep (you can delete them),
 * plus what it reads from your reviewed trades and strategy log. The chat sends the two or three that
 * bear on a message with it; nothing here leaves the device otherwise.
 */
function MemorySection() {
  const notes = useMemory((s) => s.notes);
  const removeNote = useMemory((s) => s.removeNote);
  const clearNotes = useMemory((s) => s.clearNotes);
  const { journal } = useTrading();
  const log = useLab((s) => s.log);
  const fromTrades = notesFromJournal(journal).length;
  const fromLab = notesFromLabLog(log).length;
  return (
    <section>
      <div className="coach-title">
        <strong>What Valine remembers</strong>
        <span className="muted">kept on this device; the chat reads the few that bear on each message</span>
      </div>
      {notes.length === 0 ? (
        <p className="muted">
          Nothing in your words yet. Tell the chat &ldquo;remember that &hellip;&rdquo; and it keeps the note here.
        </p>
      ) : (
        <ul className="memory-list">
          {notes.map((n) => (
            <li key={n.id}>
              <span>{n.text}</span>
              {n.tags.length > 0 && <span className="muted"> · {n.tags.join(", ")}</span>}{" "}
              <button type="button" className="link" onClick={() => removeNote(n.id)}>
                Forget
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="muted">
        Also read from your records: {fromTrades} reviewed {fromTrades === 1 ? "trade" : "trades"} and {fromLab} {fromLab === 1 ? "idea" : "ideas"} in the strategy log.
        {notes.length > 0 && (
          <>
            {" "}
            <button
              type="button"
              className="link"
              onClick={() => {
                if (window.confirm("Forget every note you asked Valine to keep? Your trades and strategy log stay.")) clearNotes();
              }}
            >
              Forget all my notes
            </button>
          </>
        )}
      </p>
    </section>
  );
}
