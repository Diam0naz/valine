"use client";

import { cachedJson, savedAt } from "@/lib/offline/fetch";
import { useMemo, useState } from "react";
import type { Metrics } from "@/lib/lab/engine";
import {
  CONDITIONS,
  PRESETS,
  describeCustom,
  parseCond,
  parseCustom,
  presetById,
  presetParams,
  specKey,
  sweepValues as sweepValuesOf,
  type Cond,
  type CustomSpec,
  type Group,
  type RuleSpec,
} from "@/lib/lab/rules";
import { useLab } from "@/lib/lab/store";
import { historyCheck, luckCheck, variantKey, type ReturnStats } from "@/lib/lab/luck";
import { judge, logSummary, type Fate } from "@/lib/lab/log";
import { beats } from "@/lib/lab/walkforward";
import { ask } from "../Chat";
import { OrderCard } from "../OrderCard";

type Row = Pick<Metrics, "cagr" | "maxDrawdown" | "calmar" | "trades" | "winRate" | "exposure" | "endValue" | "avgTrade" | "payoff">;
interface Side {
  metrics: Metrics;
  equity: { time: number; value: number }[];
  switchedOffDays: number;
}
interface Base {
  token: string;
  mint?: string;
  source: "binance" | "onchain";
  history: { from: number; to: number; days: number };
  split: number;
  costs: { feeBps: number; spreadBps: number };
  safetySwitch: boolean;
  warnings: string[];
}
interface Single extends Base {
  mode: "single";
  rule: { id: string; name: string; about?: string };
  spec: RuleSpec;
  fitted: Side;
  unseen: Side;
  hold: { fitted: Metrics; unseen: Side };
  lookahead: { ok: true } | { ok: false; at: number };
  /** daily return stats of the unseen years, for the luck check; null when too short or flat */
  unseenStats?: ReturnStats | null;
}
interface WalkRow {
  trainFrom: number;
  testFrom: number;
  testTo: number;
  chosenName: string;
  trainCalmar: number | null;
  test: Row;
  hold: Row;
  /** the window's own return and holding's, not annualised: a 6-month stretch annualises into nonsense */
  ret: number;
  holdRet: number;
}
interface Walk extends Base {
  mode: "walkforward";
  rule: { id: string; name: string; about?: string };
  spec: RuleSpec;
  tuned: { label: string; values: number } | null;
  sizes: { trainDays: number; testDays: number };
  windows: WalkRow[];
  metrics: Metrics;
  equity: { time: number; value: number }[];
  hold: { metrics: Metrics; equity: { time: number; value: number }[] };
  madeMoney: number;
  beatHold: number;
  settingsChosen: number;
  testYears: number;
  stats: ReturnStats | null;
  lookahead: { ok: true } | { ok: false; at: number };
  verdict: string;
}
interface Compare extends Base {
  mode: "compare";
  rows: { spec: RuleSpec; name: string; group: string; fitted: Row; unseen: Row; lookahead: boolean }[];
  hold: { fitted: Row; unseen: Row };
}
interface Sweep extends Base {
  mode: "sweep";
  rule: { name: string };
  param: { key: string; label: string; unit: string; current: number };
  points: { value: number; fitted: Row; unseen: Row }[];
  hold: Row;
  verdict: string;
}

const pct = (x: number | null | undefined, d = 1) => (x === null || x === undefined ? "—" : `${(x * 100).toFixed(d)}%`);
/** a return with its sign: "+1.8%", "-0.4%" */
const signedPct = (x: number | null | undefined) => (x === null || x === undefined ? "—" : `${x > 0 ? "+" : ""}${(x * 100).toFixed(2)}%`);
/** average win and average loss, and how many losses one win pays for */
const winLoss = (m: Metrics) =>
  m.avgWin === null && m.avgLoss === null
    ? "—"
    : `${signedPct(m.avgWin)} / ${signedPct(m.avgLoss)}${m.payoff !== null ? ` (${m.payoff.toFixed(1)}×)` : ""}`;
const ratio = (x: number | null | undefined) => (x === null || x === undefined ? "—" : x.toFixed(2));
const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
const money = (x: number) => `$${Math.round(x).toLocaleString("en-US")}`;
const GROUPS: Group[] = ["Trend", "Breakout", "Momentum", "Mean reversion", "Benchmark"];

/**
 * The lab: a library of rules (and your own), tested on a token's daily history, scored only on the
 * years they weren't fitted on, after costs, against simply holding. Compare them all, check that a
 * result isn't one lucky setting, and run a rule live: Pulse prepares a card when it says to move.
 * Method after the AI trading contest (github.com/Revelio-Trading/ai-trading-contest).
 */
export function LabPanel() {
  const [view, setView] = useState<"test" | "compare" | "build">("test");
  const [token, setToken] = useState("SOL");
  const [split, setSplit] = useState("");
  const [mult, setMult] = useState(1);
  const [guard, setGuard] = useState(false);
  const [spec, setSpec] = useState<RuleSpec>({ kind: "preset", id: "three_averages", params: presetParams(presetById("three_averages")!) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [single, setSingle] = useState<Single | null>(null);
  const [sweep, setSweep] = useState<Sweep | null>(null);
  const [compare, setCompare] = useState<Compare | null>(null);
  const [walk, setWalk] = useState<Walk | null>(null);
  const logIdea = useLab((s) => s.logIdea);
  const addRun = useLab((s) => s.addRun);
  const addTrials = useLab((s) => s.addTrials);
  const saved = useLab((s) => s.saved);
  /** Every variant tested counts toward the luck check, whatever the view. */
  const tried = (specs: RuleSpec[], d: Base) =>
    addTrials(specs.map((sp) => variantKey({ spec: sp, token: d.token, costMultiplier: mult, safetySwitch: guard, split: d.split })));

  async function call<T>(body: Record<string, unknown>): Promise<T | null> {
    setBusy(true);
    setError(null);
    try {
      // A backtest is read-only: the same request's last result is a fair stand-in when offline.
      const payload = JSON.stringify({ token, costMultiplier: mult, safetySwitch: guard, ...(split && { split: Math.floor(Date.parse(split) / 1000) }), ...body });
      const r = await cachedJson<T>("/api/lab", {
        source: "Lab",
        key: `lab:${payload}`,
        init: { method: "POST", headers: { "content-type": "application/json" }, body: payload },
        timeoutMs: 60_000,
      });
      setNote(r.stale ? `Offline: this is the result from ${savedAt(r.at).replace(/^saved /, "")}, saved on this device.` : null);
      return r.data;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Backtest failed");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function runTest(s: RuleSpec = spec) {
    setSweep(null);
    const d = await call<Single>({ spec: s });
    if (!d) return;
    tried([d.spec], d);
    setWalk(null);
    setSingle(d);
    {
      const trials = Math.max(1, useLab.getState().trials.length);
      const luck = d.unseenStats ? luckCheck(d.unseenStats, trials) : null;
      const years = (d.history.to - d.split) / 86_400 / 365;
      const j = judge({
        test: "single",
        cagr: d.unseen.metrics.cagr,
        beatsHold: beats(d.unseen.metrics, d.hold.unseen.metrics),
        trades: d.unseen.metrics.trades,
        lookaheadOk: d.lookahead.ok,
        luckPass: luck ? luck.pass : null,
        trials,
        history: luck ? historyCheck(luck.sharpeYear, years) : null,
      });
      logIdea({ key: ideaKey(d.spec, d.token), at: Date.now(), token: d.token, name: d.rule.name, test: "single", ...j });
    }
    addRun({
      at: Date.now(),
      rule: specKey(d.spec),
      name: d.rule.name,
      token: d.token,
      costMultiplier: mult,
      safetySwitch: guard,
      unseenCalmar: d.unseen.metrics.calmar,
      unseenDays: Math.round((d.history.to - d.split) / 86_400),
    });
  }

  async function runWalk() {
    setSweep(null);
    const d = await call<Walk>({ spec, mode: "walkforward" });
    if (!d) return;
    // Every setting tuned in every window counts toward the luck check: that's how many were tried.
    const p = spec.kind === "preset" ? presetById(spec.id) : undefined;
    tried(d.tuned && p?.sweep && spec.kind === "preset" ? sweepAround(spec, p.sweep) : [d.spec], d);
    setSingle(null);
    setWalk(d);
    const trials = Math.max(1, useLab.getState().trials.length);
    const luck = d.stats ? luckCheck(d.stats, trials) : null;
    const j = judge({
      test: "walkforward",
      cagr: d.metrics.cagr,
      beatsHold: beats(d.metrics, d.hold.metrics),
      trades: d.metrics.trades,
      lookaheadOk: d.lookahead.ok,
      luckPass: luck ? luck.pass : null,
      trials,
      history: luck ? historyCheck(luck.sharpeYear, d.testYears) : null,
      windows: { n: d.windows.length, beatHold: d.beatHold },
    });
    logIdea({ key: ideaKey(d.spec, d.token), at: Date.now(), token: d.token, name: d.rule.name, test: "walkforward", ...j });
  }

  async function runSweep() {
    const d = await call<Sweep>({ spec, mode: "sweep" });
    if (!d) return;
    if (spec.kind === "preset") tried(d.points.map((p) => ({ ...spec, params: { ...spec.params, [d.param.key]: p.value } })), d);
    setSweep(d);
  }

  async function runCompare() {
    const d = await call<Compare>({ mode: "compare", extra: saved.map((c) => ({ custom: c })) });
    if (!d) return;
    tried(d.rows.map((r) => r.spec), d);
    setCompare(d);
    for (const r of d.rows.slice(0, 3)) {
      addRun({ at: Date.now(), rule: specKey(r.spec), name: r.name, token: d.token, costMultiplier: mult, safetySwitch: guard, unseenCalmar: r.unseen.calmar, unseenDays: Math.round((d.history.to - d.split) / 86_400) });
    }
  }

  return (
    <div className="lab">
      {note && <p className="stale-note">{note}</p>}
      <div className="lab-tabs">
        {(
          [
            ["test", "Test a rule"],
            ["compare", "Compare all"],
            ["build", "Build your own"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} type="button" className={view === id ? "on" : ""} onClick={() => setView(id)}>
            {label}
          </button>
        ))}
      </div>

      <div className="lab-form">
        <label>
          Token
          <input value={token} onChange={(e) => setToken(e.target.value)} placeholder="SOL, BTC, a mint…" />
        </label>
        <label title="Bars before this date are for fitting; only the years after it count. Empty: the last 40%.">
          Unseen from
          <input type="date" value={split} onChange={(e) => setSplit(e.target.value)} />
        </label>
        <label title="Fee plus spread and price impact per side; 1x is 15 bps">
          Costs
          <span className="coach-seg">
            {[1, 2, 4].map((m) => (
              <button key={m} type="button" className={mult === m ? "on" : ""} onClick={() => setMult(m)}>
                {m}x
              </button>
            ))}
          </span>
        </label>
        <label className="pf-toggle" title="Stay out while the rule's last 8 paper trades add up to a loss">
          <input type="checkbox" checked={guard} onChange={(e) => setGuard(e.target.checked)} /> safety switch
        </label>
      </div>

      {view === "test" && (
        <>
          <RulePicker spec={spec} setSpec={setSpec} saved={saved} />
          <div className="lab-actions">
            <button type="button" className="tool-button" disabled={busy || !token.trim()} onClick={() => void runTest()}>
              {busy ? "Testing…" : "Run backtest"}
            </button>
            <button
              type="button"
              className="tool-button"
              disabled={busy || !token.trim()}
              onClick={() => void runWalk()}
              title="Tune on a stretch, test on the next stretch it never saw, roll forward to today"
            >
              Walk-forward test
            </button>
            {spec.kind === "preset" && presetById(spec.id)?.sweep && (
              <button type="button" className="tool-button" disabled={busy || !token.trim()} onClick={() => void runSweep()} title="Rerun across a range of the main setting">
                Check robustness
              </button>
            )}
          </div>
          {error && <p className="order-error">{error}</p>}
          {sweep && <SweepResult r={sweep} />}
          {single && <Result r={single} />}
          {walk && <WalkResult r={walk} />}
        </>
      )}

      {view === "compare" && (
        <>
          <p className="muted lab-note">
            Every rule in the library at its default settings{saved.length ? `, plus your ${saved.length} saved rule${saved.length > 1 ? "s" : ""}` : ""}, on the same unseen years, ranked like the AI
            contest: by return divided by worst drawdown.
          </p>
          <div className="lab-actions">
            <button type="button" className="tool-button" disabled={busy || !token.trim()} onClick={() => void runCompare()}>
              {busy ? "Testing…" : `Compare all on ${token || "…"}`}
            </button>
          </div>
          {error && <p className="order-error">{error}</p>}
          {compare && (
            <Leaderboard
              r={compare}
              onPick={(s) => {
                setSpec(s);
                setView("test");
                void runTest(s);
              }}
            />
          )}
        </>
      )}

      {view === "build" && (
        <Builder
          onTest={(c) => {
            const s: RuleSpec = { kind: "custom", custom: c };
            setSpec(s);
            setView("test");
            void runTest(s);
          }}
        />
      )}

      <StrategyLog />
      <LiveRules />
      <p className="fine muted">
        A backtest is not a promise. The method (fit on old years, judge only on unseen ones, real costs, a look-ahead check) follows Revelio
        Trading&rsquo;s AI trading contest. Spot and long-only: no leverage, never more than 100% in.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------ picker */

function RulePicker({ spec, setSpec, saved }: { spec: RuleSpec; setSpec: (s: RuleSpec) => void; saved: CustomSpec[] }) {
  const value = spec.kind === "preset" ? spec.id : `custom:${spec.custom.name}`;
  const preset = spec.kind === "preset" ? presetById(spec.id) : undefined;
  return (
    <div className="lab-rule">
      <label>
        Rule
        <select
          value={value}
          onChange={(e) => {
            const v = e.target.value;
            if (v.startsWith("custom:")) {
              const c = saved.find((x) => `custom:${x.name}` === v);
              if (c) setSpec({ kind: "custom", custom: c });
            } else {
              const p = presetById(v)!;
              setSpec({ kind: "preset", id: p.id, params: presetParams(p) });
            }
          }}
        >
          {GROUPS.map((g) => (
            <optgroup key={g} label={g}>
              {PRESETS.filter((p) => p.group === g).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.source ? ` (${p.source})` : ""}
                </option>
              ))}
            </optgroup>
          ))}
          {saved.length > 0 && (
            <optgroup label="My rules">
              {saved.map((c) => (
                <option key={c.name} value={`custom:${c.name}`}>
                  {c.name}
                </option>
              ))}
            </optgroup>
          )}
          {spec.kind === "custom" && !saved.some((c) => c.name === spec.custom.name) && (
            <option value={value}>{spec.custom.name} (unsaved)</option>
          )}
        </select>
      </label>
      <p className="muted lab-about">{preset ? preset.about : spec.kind === "custom" ? describeCustom(spec.custom) : ""}</p>
      {preset && preset.params.length > 0 && spec.kind === "preset" && (
        <div className="lab-params">
          {preset.params.map((p) => (
            <label key={p.key}>
              {p.label}
              <span>
                <input
                  type="number"
                  min={p.min}
                  max={p.max}
                  step={p.step}
                  value={spec.params?.[p.key] ?? p.default}
                  onChange={(e) => setSpec({ ...spec, params: { ...spec.params, [p.key]: Number(e.target.value) } })}
                  onBlur={() => setSpec({ ...spec, params: presetParams(preset, spec.params) })}
                />
                {p.unit && <em>{p.unit}</em>}
              </span>
            </label>
          ))}
          <button type="button" className="link" onClick={() => setSpec({ ...spec, params: presetParams(preset) })}>
            defaults
          </button>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------ result */

function Result({ r }: { r: Single }) {
  const rows: [string, (m: Metrics) => string][] = [
    ["Return a year", (m) => pct(m.cagr)],
    ["Max drawdown", (m) => pct(m.maxDrawdown)],
    ["Calmar (return ÷ drawdown)", (m) => ratio(m.calmar)],
    ["$10,000 became", (m) => money(m.endValue)],
    ["Trades", (m) => String(m.trades)],
    ["Winning round trips", (m) => pct(m.winRate, 0)],
    ["Profit per round trip", (m) => signedPct(m.avgTrade)],
    ["Average win / average loss", winLoss],
    ["Win rate needed to break even", (m) => pct(m.breakEvenWinRate, 0)],
    ["Days in the market", (m) => pct(m.exposure, 0)],
    ["Costs paid", (m) => money(m.costsPaid)],
  ];
  return (
    <section className="lab-result">
      <div className="coach-title">
        <strong>
          {r.rule.name} · {r.token}
        </strong>
        <span className="muted">
          {r.history.days} days from {r.source === "binance" ? "Binance" : "on-chain pools"} ({day(r.history.from)} to {day(r.history.to)}) · unseen from{" "}
          {day(r.split)} · costs {r.costs.feeBps + r.costs.spreadBps} bps a side{r.safetySwitch ? " · safety switch on" : ""}
        </span>
      </div>
      {r.rule.about && <p className="muted lab-about">{r.rule.about}</p>}
      {r.warnings.map((w) => (
        <p key={w} className="order-warning">
          {w}
        </p>
      ))}
      <table className="yield-table lab-table">
        <thead>
          <tr>
            <th />
            <th className="num">Fitted years</th>
            <th className="num">Unseen years</th>
            <th className="num">Hold, unseen</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, f]) => (
            <tr key={label}>
              <td>{label}</td>
              <td className="num muted">{f(r.fitted.metrics)}</td>
              <td className="num">
                <strong>{f(r.unseen.metrics)}</strong>
              </td>
              <td className="num">{f(r.hold.unseen.metrics)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Curve a={r.unseen.equity} b={r.hold.unseen.equity} />
      <p className="lab-verdict">
        {verdict(r.unseen.metrics, r.hold.unseen.metrics)}{" "}
        {r.lookahead.ok ? "Look-ahead check passed." : `Look-ahead check FAILED at ${day(r.lookahead.at)}: the rule reads data it couldn't have had.`}
        {r.unseen.switchedOffDays > 0 && ` The safety switch kept it out ${r.unseen.switchedOffDays} days.`}{" "}
        <button
          type="button"
          className="link"
          onClick={() =>
            ask(
              `Explain this backtest like a coach: ${r.rule.name} on ${r.token}. Fitted years: ${pct(r.fitted.metrics.cagr)} a year, ${pct(r.fitted.metrics.maxDrawdown)} max drawdown. Unseen years: ${pct(r.unseen.metrics.cagr)} a year, ${pct(r.unseen.metrics.maxDrawdown)} drawdown, ${r.unseen.metrics.trades} trades, ${pct(r.unseen.metrics.winRate, 0)} of round trips won, ${signedPct(r.unseen.metrics.avgTrade)} profit per round trip, average win ${signedPct(r.unseen.metrics.avgWin)} vs average loss ${signedPct(r.unseen.metrics.avgLoss)}. Holding: ${pct(r.hold.unseen.metrics.cagr)}, ${pct(r.hold.unseen.metrics.maxDrawdown)}. Warnings: ${r.warnings.join(" ") || "none"}. What does it show, what doesn't it, and what would prove the rule doesn't work?`,
            )
          }
        >
          Explain this
        </button>
      </p>
      <PayoffLine m={r.unseen.metrics} />
      <LuckLine r={r} />
      <HistoryLine stats={r.unseenStats ?? null} years={(r.history.to - r.split) / 86_400 / 365} />
      <StartLive spec={r.spec} name={r.rule.name} token={r.token} />
    </section>
  );
}

/** The luck check: the bar rises with every variant this device has tried. */
function LuckLine({ r }: { r: Single }) {
  const trials = useLab((s) => s.trials.length);
  if (!r.unseenStats) return <p className="lab-luck muted">Luck check: not enough unseen days to judge.</p>;
  const l = luckCheck(r.unseenStats, Math.max(1, trials));
  return (
    <p className={`lab-luck ${l.pass ? "up" : "warn"}`}>
      <strong>{l.pass ? "Passes the luck check" : "Could be luck"}</strong>{" "}
      <span className="muted">
        · Sharpe {l.sharpeYear.toFixed(2)}/yr vs a bar of {l.barYear.toFixed(2)} · {l.trials} variant{l.trials === 1 ? "" : "s"} tried on this device
      </span>
      <br />
      <span className="muted">{l.text}</span>
    </p>
  );
}

/** One honest sentence on the unseen years: a loss is a loss, even when holding lost more. */
function verdict(u: Row, h: Row): string {
  if (u.cagr <= 0) {
    return u.cagr > h.cagr
      ? `Lost money on the unseen years (${pct(u.cagr)} a year), though less than holding (${pct(h.cagr)}).`
      : `Lost money on the unseen years (${pct(u.cagr)} a year), more than holding (${pct(h.cagr)}).`;
  }
  const better = u.calmar !== null && h.calmar !== null && u.calmar > h.calmar;
  return better
    ? `Beat holding on the unseen years by return per unit of drawdown (Calmar ${ratio(u.calmar)} vs ${ratio(h.calmar)}).`
    : `Made money on the unseen years but did not beat simply holding by return per unit of drawdown.`;
}

function Curve({ a, b }: { a: { time: number; value: number }[]; b: { time: number; value: number }[] }) {
  if (a.length < 2) return null;
  const all = [...a, ...b];
  const t0 = Math.min(...all.map((p) => p.time));
  const t1 = Math.max(...all.map((p) => p.time));
  const lo = Math.min(...all.map((p) => p.value));
  const hi = Math.max(...all.map((p) => p.value));
  const pts = (s: typeof a) => s.map((p) => `${((p.time - t0) / (t1 - t0 || 1)) * 100},${40 - ((p.value - lo) / (hi - lo || 1)) * 38 - 1}`).join(" ");
  return (
    <div className="lab-curve">
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden>
        <polyline points={pts(b)} className="hold" fill="none" vectorEffect="non-scaling-stroke" />
        <polyline points={pts(a)} className="rule" fill="none" vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="muted">
        <span className="lab-key rule" /> the rule <span className="lab-key hold" /> holding · unseen years
      </span>
    </div>
  );
}

/* ------------------------------------------------------------- sweep */

function SweepResult({ r }: { r: Sweep }) {
  const max = Math.max(0.01, ...r.points.map((p) => Math.abs(p.unseen.calmar ?? 0)), Math.abs(r.hold.calmar ?? 0));
  const pos = (x: number | null) => `${50 + ((x ?? 0) / max) * 48}%`;
  return (
    <section className="lab-result">
      <div className="coach-title">
        <strong>Robustness: {r.param.label}</strong>
        <span className="muted">
          unseen-years Calmar at each setting, {r.rule.name} on {r.token}
        </span>
      </div>
      <ul className="lab-sweep">
        {r.points.map((p) => (
          <li key={p.value} className={p.value === r.param.current ? "current" : ""}>
            <span className="num">
              {p.value}
              {r.param.unit ? ` ${r.param.unit}` : ""}
            </span>
            <span className="lab-sweep-bar">
              <span className="zero" />
              <span className="hold" style={{ left: pos(r.hold.calmar) }} title={`holding: ${ratio(r.hold.calmar)}`} />
              <span
                className={`bar ${(p.unseen.calmar ?? 0) >= 0 ? "up" : "down"}`}
                style={(p.unseen.calmar ?? 0) >= 0 ? { left: "50%", width: `calc(${pos(p.unseen.calmar)} - 50%)` } : { left: pos(p.unseen.calmar), width: `calc(50% - ${pos(p.unseen.calmar)})` }}
              />
            </span>
            <span className="num">{ratio(p.unseen.calmar)}</span>
            <span className="num muted">{pct(p.unseen.cagr)}/yr</span>
          </li>
        ))}
      </ul>
      <p className="lab-verdict">
        {r.verdict} <span className="muted">The dashed mark is holding ({ratio(r.hold.calmar)}).</span>
      </p>
      {r.warnings.map((w) => (
        <p key={w} className="order-warning">
          {w}
        </p>
      ))}
    </section>
  );
}

/* ------------------------------------------------------- leaderboard */

function Leaderboard({ r, onPick }: { r: Compare; onPick: (s: RuleSpec) => void }) {
  return (
    <section className="lab-result">
      <div className="coach-title">
        <strong>Leaderboard · {r.token}</strong>
        <span className="muted">
          {r.history.days} days · unseen from {day(r.split)} · ranked by unseen Calmar
        </span>
      </div>
      {r.warnings.map((w) => (
        <p key={w} className="order-warning">
          {w}
        </p>
      ))}
      <table className="yield-table lab-table lab-board">
        <thead>
          <tr>
            <th>#</th>
            <th>Rule</th>
            <th className="num">Return/yr</th>
            <th className="num">Max DD</th>
            <th className="num">Calmar</th>
            <th className="num">Trades</th>
            <th className="num" title="Calmar on the years it was fitted on: compare with unseen">Fitted</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {(() => {
            const holdCalmar = r.hold.unseen.calmar ?? -Infinity;
            const out: React.ReactNode[] = [];
            let holdShown = false;
            r.rows.forEach((x, i) => {
              if (!holdShown && (x.unseen.calmar ?? -Infinity) < holdCalmar) {
                out.push(<HoldRow key="hold" h={r.hold} />);
                holdShown = true;
              }
              out.push(
                <tr key={`${x.name}${i}`}>
                  <td className="num muted">{i + 1}</td>
                  <td>
                    <strong>{x.name}</strong> <span className="muted">· {x.group}</span>
                    {!x.lookahead && <span className="chip">peeks</span>}
                  </td>
                  <td className={`num ${x.unseen.cagr >= 0 ? "up" : "down"}`}>{pct(x.unseen.cagr)}</td>
                  <td className="num">{pct(x.unseen.maxDrawdown)}</td>
                  <td className="num">
                    <strong>{ratio(x.unseen.calmar)}</strong>
                  </td>
                  <td className="num">{x.unseen.trades}</td>
                  <td className="num muted">{ratio(x.fitted.calmar)}</td>
                  <td>
                    <button type="button" className="link" onClick={() => onPick(x.spec)}>
                      open
                    </button>
                  </td>
                </tr>,
              );
            });
            if (!holdShown) out.push(<HoldRow key="hold" h={r.hold} />);
            return out;
          })()}
        </tbody>
      </table>
    </section>
  );
}

function HoldRow({ h }: { h: Compare["hold"] }) {
  return (
    <tr className="lab-hold-row">
      <td />
      <td>
        <strong>Buy and hold</strong> <span className="muted">· the bar to clear</span>
      </td>
      <td className={`num ${h.unseen.cagr >= 0 ? "up" : "down"}`}>{pct(h.unseen.cagr)}</td>
      <td className="num">{pct(h.unseen.maxDrawdown)}</td>
      <td className="num">
        <strong>{ratio(h.unseen.calmar)}</strong>
      </td>
      <td className="num">1</td>
      <td className="num muted">{ratio(h.fitted.calmar)}</td>
      <td />
    </tr>
  );
}

/* ----------------------------------------------------------- builder */

const condDefault = (type: Cond["type"]): Cond => parseCond({ type })!;

function CondList({ title, hint, list, setList }: { title: string; hint: string; list: Cond[]; setList: (l: Cond[]) => void }) {
  return (
    <div className="lab-conds">
      <span className="label">{title}</span>
      <span className="muted">{hint}</span>
      {list.map((c, i) => {
        const def = CONDITIONS.find((d) => d.type === c.type)!;
        const set = (patch: Record<string, unknown>) => setList(list.map((x, j) => (j === i ? (parseCond({ ...x, ...patch }) ?? x) : x)));
        return (
          <div key={i} className="lab-cond">
            <select value={c.type} onChange={(e) => setList(list.map((x, j) => (j === i ? condDefault(e.target.value as Cond["type"]) : x)))}>
              {CONDITIONS.map((d) => (
                <option key={d.type} value={d.type}>
                  {d.label}
                </option>
              ))}
            </select>
            {def.params.map((p) => (
              <label key={p.key}>
                <input type="number" min={p.min} max={p.max} step={p.step} value={(c as unknown as Record<string, number>)[p.key]} onChange={(e) => set({ [p.key]: Number(e.target.value) })} />
                <em>{p.label}</em>
              </label>
            ))}
            {def.extra?.ma && (
              <select value={(c as { ma: string }).ma} onChange={(e) => set({ ma: e.target.value })}>
                <option value="sma">SMA</option>
                <option value="ema">EMA</option>
              </select>
            )}
            <button type="button" className="link" onClick={() => setList(list.filter((_, j) => j !== i))} aria-label="Remove condition">
              remove
            </button>
          </div>
        );
      })}
      {list.length < 6 && (
        <button type="button" className="link lab-add" onClick={() => setList([...list, condDefault(list.length ? "rsi_above" : "above_ma")])}>
          + add a condition
        </button>
      )}
    </div>
  );
}

function Builder({ onTest }: { onTest: (c: CustomSpec) => void }) {
  const saved = useLab((s) => s.saved);
  const save = useLab((s) => s.saveCustom);
  const remove = useLab((s) => s.removeCustom);
  const [name, setName] = useState("My rule");
  const [entry, setEntry] = useState<Cond[]>([condDefault("above_ma"), { ...condDefault("rsi_below"), n: 2, level: 10 } as Cond]);
  const [exit, setExit] = useState<Cond[]>([{ ...condDefault("rsi_above"), n: 2, level: 70 } as Cond]);
  const [stop, setStop] = useState("8");
  const [take, setTake] = useState("");
  const [days, setDays] = useState("10");
  const [size, setSize] = useState("100");
  const parsed = useMemo(
    () => parseCustom({ name, entry, exit, stopPct: Number(stop) || undefined, takePct: Number(take) || undefined, maxDays: Number(days) || undefined, sizePct: Number(size) || 100 }),
    [name, entry, exit, stop, take, days, size],
  );
  const [savedNote, setSavedNote] = useState<string | null>(null);
  return (
    <section className="lab-builder">
      <label className="lab-name">
        Name
        <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
      </label>
      <CondList title="Buy when" hint="all of these hold at a daily close" list={entry} setList={setEntry} />
      <CondList title="Sell when" hint="any one of these holds" list={exit} setList={setExit} />
      <div className="lab-params">
        <label>
          Stop
          <span>
            <input type="number" min={0} max={90} step={0.5} value={stop} onChange={(e) => setStop(e.target.value)} placeholder="off" />
            <em>% below entry</em>
          </span>
        </label>
        <label>
          Target
          <span>
            <input type="number" min={0} max={1000} step={1} value={take} onChange={(e) => setTake(e.target.value)} placeholder="off" />
            <em>% above entry</em>
          </span>
        </label>
        <label>
          Max hold
          <span>
            <input type="number" min={0} max={365} step={1} value={days} onChange={(e) => setDays(e.target.value)} placeholder="off" />
            <em>days</em>
          </span>
        </label>
        <label>
          Size
          <span>
            <input type="number" min={1} max={100} step={1} value={size} onChange={(e) => setSize(e.target.value)} />
            <em>% of budget</em>
          </span>
        </label>
      </div>
      {"error" in parsed ? <p className="order-warning">{parsed.error}</p> : <p className="lab-verdict">{describeCustom(parsed)}</p>}
      <div className="lab-actions">
        <button type="button" className="tool-button" disabled={"error" in parsed} onClick={() => !("error" in parsed) && onTest(parsed)}>
          Test it
        </button>
        <button
          type="button"
          className="tool-button"
          disabled={"error" in parsed}
          onClick={() => {
            if ("error" in parsed) return;
            save(parsed);
            setSavedNote(`Saved: "${parsed.name}" is in the rule list and joins Compare all.`);
          }}
        >
          Save
        </button>
        {savedNote && <span className="muted">{savedNote}</span>}
      </div>
      {saved.length > 0 && (
        <div className="lab-saved">
          <span className="label">My rules</span>
          <ul>
            {saved.map((c) => (
              <li key={c.name}>
                <strong>{c.name}</strong> <span className="muted">{describeCustom(c)}</span>
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    setName(c.name);
                    setEntry(c.entry);
                    setExit(c.exit);
                    setStop(c.stopPct ? String(c.stopPct) : "");
                    setTake(c.takePct ? String(c.takePct) : "");
                    setDays(c.maxDays ? String(c.maxDays) : "");
                    setSize(String(c.sizePct));
                  }}
                >
                  edit
                </button>
                <button type="button" className="link" onClick={() => remove(c.name)}>
                  delete
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/* --------------------------------------------------------------- live */

function StartLive({ spec, name, token }: { spec: RuleSpec; name: string; token: string }) {
  const addLive = useLab((s) => s.addLive);
  const [budget, setBudget] = useState(90);
  const [done, setDone] = useState(false);
  if (spec.kind === "preset" && spec.id === "hold") return null;
  if (done) return <p className="order-done">Running live: Pulse checks the daily closes and prepares a card when the rule says to move. See below.</p>;
  return (
    <div className="lab-live-start">
      <span>Run it live on {token} with $</span>
      <input type="number" min={3} value={budget} onChange={(e) => setBudget(Math.max(3, Number(e.target.value) || 3))} />
      <span className="muted">(the rule&rsquo;s 0–100% is a share of this; you sign every trade)</span>
      <button
        type="button"
        className="tool-button"
        onClick={() => {
          addLive({ id: `live-${Date.now().toString(36)}`, spec, name, token, budgetUsd: budget, target: null, checkedAt: null });
          setDone(true);
        }}
      >
        Start
      </button>
    </div>
  );
}

function LiveRules() {
  const live = useLab((s) => s.live);
  const remove = useLab((s) => s.removeLive);
  if (!live.length) return null;
  return (
    <section>
      <span className="label">Live rules</span>
      <ul className="lab-live">
        {live.map((r) => (
          <li key={r.id}>
            <div className="watch-row">
              <span className={`led ${r.target ? "live" : "armed"}`} />
              <strong>{r.token}</strong>
              <span>
                {r.name} · ${r.budgetUsd}
              </span>
              <span className="lab-meter" title="How much of the budget the rule wants in">
                <span style={{ width: `${Math.round((r.target ?? 0) * 100)}%` }} />
              </span>
              <span className="muted num">
                {r.target === null ? "first check…" : `${Math.round(r.target * 100)}% in`}
                {r.levels && ` · 50d ${r.levels["50"]?.toPrecision(4) ?? "—"} · 150d ${r.levels["150"]?.toPrecision(4) ?? "—"} · 200d ${r.levels["200"]?.toPrecision(4) ?? "—"}`}
              </span>
              <button type="button" className="link" onClick={() => remove(r.id)}>
                Stop
              </button>
            </div>
            {r.note && <p className="muted">{r.note}</p>}
            {r.prepared?.kind === "loading" && <p className="muted">Preparing the card…</p>}
            {r.prepared?.kind === "ready" && <OrderCard draft={r.prepared.draft} />}
            {r.prepared?.kind === "refused" && <p className="order-error">Refused by your limits: {r.prepared.violations.join(" ")}</p>}
            {r.prepared?.kind === "error" && <p className="order-error">{r.prepared.message}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------ walk-forward */

/** One idea in the strategy log: rule, settings and token. Costs and the split don't make it a new idea. */
function ideaKey(spec: RuleSpec, token: string): string {
  return variantKey({ spec, token, costMultiplier: 0, safetySwitch: false, split: null });
}

/** The settings walk-forward tunes over, as specs, for the luck check's count. */
function sweepAround(spec: Extract<RuleSpec, { kind: "preset" }>, key: string): RuleSpec[] {
  const p = presetById(spec.id)!;
  return sweepValuesOf(p, spec.params ?? presetParams(p)).map((v) => ({ ...spec, params: { ...spec.params, [key]: v } }));
}

/** The history check: years of unseen data a score this good needs before it means much. */
function HistoryLine({ stats, years }: { stats: ReturnStats | null; years: number }) {
  if (!stats) return null;
  const sharpeYear = stats.sharpe * Math.sqrt(365);
  const h = historyCheck(sharpeYear, years);
  return (
    <p className={`lab-luck ${h.enough ? "up" : "warn"}`}>
      <strong>{h.enough ? "Enough history" : "Too little history"}</strong>{" "}
      <span className="muted">
        · {h.yearsNeeded === null ? "no positive Sharpe" : `needs about ${h.yearsNeeded.toFixed(1)} years`} · tested {years.toFixed(1)}
      </span>
      <br />
      <span className="muted">{h.text} Rule of thumb: years ≈ (3 ÷ Sharpe)², after Harvey, Liu and Zhu (2016).</span>
    </p>
  );
}

function WalkResult({ r }: { r: Walk }) {
  const trials = useLab((s) => s.trials.length);
  const months = (d: number) => (d >= 360 ? `${Math.round(d / 365)} year${d >= 700 ? "s" : ""}` : `${Math.round(d / 30.4)} months`);
  const luck = r.stats ? luckCheck(r.stats, Math.max(1, trials)) : null;
  const rows: [string, (m: Metrics) => string][] = [
    ["Return a year", (m) => pct(m.cagr)],
    ["Max drawdown", (m) => pct(m.maxDrawdown)],
    ["Calmar (return ÷ drawdown)", (m) => ratio(m.calmar)],
    ["$10,000 became", (m) => money(m.endValue)],
    ["Trades", (m) => String(m.trades)],
    ["Winning round trips", (m) => pct(m.winRate, 0)],
    ["Profit per round trip", (m) => signedPct(m.avgTrade)],
    ["Average win / average loss", winLoss],
    ["Win rate needed to break even", (m) => pct(m.breakEvenWinRate, 0)],
    ["Costs paid", (m) => money(m.costsPaid)],
  ];
  return (
    <section className="lab-result">
      <div className="coach-title">
        <strong>
          Walk-forward · {r.rule.name} · {r.token}
        </strong>
        <span className="muted">
          tune on {months(r.sizes.trainDays)}, test on the next {months(r.sizes.testDays)}, roll forward · {r.windows.length} test windows ({r.testYears.toFixed(1)} years) · costs{" "}
          {r.costs.feeBps + r.costs.spreadBps} bps a side{r.safetySwitch ? " · safety switch on" : ""}
        </span>
      </div>
      <p className="muted lab-about">
        {r.tuned
          ? `Each window picks the best of ${r.tuned.values} values of "${r.tuned.label}" on its tuning stretch only, then tests that pick on the stretch after it. It picked ${r.settingsChosen} different value${r.settingsChosen === 1 ? "" : "s"} across the windows${r.settingsChosen > Math.ceil(r.windows.length / 2) ? ": the best setting keeps moving, a sign there's little stable edge" : ""}.`
          : "This rule has no setting to tune, so it's tested as it is on each window in turn."}
      </p>
      {r.warnings.map((w) => (
        <p key={w} className="order-warning">
          {w}
        </p>
      ))}
      <table className="yield-table lab-table">
        <thead>
          <tr>
            <th />
            <th className="num">Test windows, chained</th>
            <th className="num">Hold, same days</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, f]) => (
            <tr key={label}>
              <td>{label}</td>
              <td className="num">
                <strong>{f(r.metrics)}</strong>
              </td>
              <td className="num">{f(r.hold.metrics)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Curve a={r.equity} b={r.hold.equity} />
      <table className="yield-table lab-table lab-windows">
        <thead>
          <tr>
            <th>Test window</th>
            {r.tuned && <th>Picked</th>}
            <th className="num">Return</th>
            <th className="num">Hold</th>
            <th className="num">Max DD</th>
            <th className="num">Beat hold</th>
          </tr>
        </thead>
        <tbody>
          {r.windows.map((w) => {
            const win = beatsRow(w.test, w.hold);
            return (
              <tr key={w.testFrom}>
                <td className="muted">
                  {day(w.testFrom)} to {day(w.testTo)}
                </td>
                {r.tuned && <td>{w.chosenName}</td>}
                <td className={`num ${w.ret > 0 ? "up" : "down"}`}>{pct(w.ret)}</td>
                <td className="num muted">{pct(w.holdRet)}</td>
                <td className="num">{pct(w.test.maxDrawdown)}</td>
                <td className={`num ${win ? "up" : "down"}`}>{win ? "yes" : "no"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="lab-verdict">
        {r.verdict} {r.lookahead.ok ? "Look-ahead check passed." : `Look-ahead check FAILED at ${day(r.lookahead.at)}: the rule reads data it couldn't have had.`}{" "}
        <button
          type="button"
          className="link"
          onClick={() =>
            ask(
              `Explain this walk-forward test like a coach: ${r.rule.name} on ${r.token}, tuned on ${months(r.sizes.trainDays)} and tested on the next ${months(r.sizes.testDays)}, ${r.windows.length} windows. Chained test windows: ${pct(r.metrics.cagr)} a year, ${pct(r.metrics.maxDrawdown)} max drawdown, ${r.metrics.trades} trades. Holding the same days: ${pct(r.hold.metrics.cagr)}, ${pct(r.hold.metrics.maxDrawdown)}. Beat holding in ${r.beatHold} of ${r.windows.length} windows; ${r.settingsChosen} different settings picked. What does it show, and what would make me drop it?`,
            )
          }
        >
          Explain this
        </button>
      </p>
      <PayoffLine m={r.metrics} />
      {luck ? (
        <p className={`lab-luck ${luck.pass ? "up" : "warn"}`}>
          <strong>{luck.pass ? "Passes the luck check" : "Could be luck"}</strong>{" "}
          <span className="muted">
            · Sharpe {luck.sharpeYear.toFixed(2)}/yr vs a bar of {luck.barYear.toFixed(2)} · {luck.trials} variant{luck.trials === 1 ? "" : "s"} tried on this device
          </span>
        </p>
      ) : (
        <p className="lab-luck muted">Luck check: not enough test days to judge.</p>
      )}
      <HistoryLine stats={r.stats} years={r.testYears} />
      <StartLive spec={r.spec} name={r.rule.name} token={r.token} />
    </section>
  );
}

/** beats() reads only cagr and calmar, which a Row has. */
const beatsRow = (a: Row, b: Row) => beats(a as Metrics, b as Metrics);

/* ------------------------------------------------------ strategy log */

const FATE_LABEL: Record<Fate, string> = { survived: "Survived", unproven: "Unproven", died: "Died" };

/** Every idea tested on this device, what became of it and why. Newest first. */
function StrategyLog() {
  const log = useLab((s) => s.log);
  const setNote = useLab((s) => s.setLogNote);
  const remove = useLab((s) => s.removeLog);
  const [all, setAll] = useState(false);
  if (!log.length) return null;
  const count = (f: Fate) => log.filter((x) => x.fate === f).length;
  const shown = all ? log : log.slice(0, 8);
  return (
    <section className="lab-log">
      <div className="coach-title">
        <strong>Strategy log</strong>
        <span className="muted">
          {log.length} idea{log.length === 1 ? "" : "s"} · {count("survived")} survived · {count("unproven")} unproven · {count("died")} died
        </span>
      </div>
      <ul>
        {shown.map((x) => (
          <li key={x.key}>
            <div className="lab-log-row">
              <span className={`lab-fate ${x.fate}`}>{FATE_LABEL[x.fate]}</span>
              <strong>{x.name}</strong>
              <span className="muted">
                · {x.token} · {x.test === "walkforward" ? "walk-forward" : "single split"} · {new Date(x.at).toISOString().slice(0, 10)}
              </span>
              <button type="button" className="link" onClick={() => remove(x.key)} title="Remove from the log">
                Remove
              </button>
            </div>
            <p className="muted">{x.reason}</p>
            <input
              className="lab-log-note"
              defaultValue={x.note ?? ""}
              placeholder="Your note: what you expected, what you'll try next"
              maxLength={280}
              onBlur={(e) => setNote(x.key, e.target.value.trim())}
            />
          </li>
        ))}
      </ul>
      <div className="lab-actions">
        {log.length > 8 && (
          <button type="button" className="link" onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show all ${log.length}`}
          </button>
        )}
        <button
          type="button"
          className="link"
          onClick={() => ask(`Be my coach and review my strategy log. ${logSummary(log)}\nWhat patterns do you see in what died, and what's the one idea worth testing next?`)}
        >
          Review with the coach
        </button>
      </div>
    </section>
  );
}

/**
 * Win rate isn't the score (added 31 Dec): a rule that wins rarely can still pay when each win covers
 * several losses, and one that wins often can lose. One line on which this is.
 */
function PayoffLine({ m }: { m: Metrics }) {
  if (m.winRate === null || m.avgTrade === null || m.roundTrips < 3) return null;
  const won = pct(m.winRate, 0);
  const need = m.breakEvenWinRate !== null ? pct(m.breakEvenWinRate, 0) : null;
  const pays = m.payoff !== null ? `each win paid for ${m.payoff.toFixed(1)} losses` : null;
  const text =
    m.avgTrade > 0
      ? m.winRate < 0.5
        ? `Won only ${won} of round trips but made ${signedPct(m.avgTrade)} per round trip: ${pays ?? "the wins were big"}${need ? `, so it needed just ${need} to break even` : ""}.`
        : `Won ${won} of round trips and made ${signedPct(m.avgTrade)} per round trip${need ? `; it needed ${need} to break even` : ""}.`
      : m.winRate >= 0.5
        ? `Won ${won} of round trips yet lost ${signedPct(m.avgTrade)} per round trip: the losses were bigger than the wins${need ? `, so it needed ${need} to break even` : ""}.`
        : `Won ${won} of round trips and lost ${signedPct(m.avgTrade)} per round trip${need ? `; it needed ${need} to break even` : ""}.`;
  return <p className={`lab-luck ${m.avgTrade > 0 ? "up" : "warn"}`}><strong>Per trade</strong> <span className="muted">{text}</span></p>;
}
