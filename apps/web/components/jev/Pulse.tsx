"use client";

import { useEffect } from "react";
import { describePlan, type Plan } from "@/lib/jev/plans";
import { useJev, type PulseEvent } from "@/lib/jev/store";
import { chartKey } from "@/lib/terminal/model";
import { useTerminal } from "@/lib/terminal/store";
import { ask } from "../Chat";
import { OrderCard } from "../OrderCard";

const ago = (ms: number) => {
  const s = Math.round((Date.now() - ms) / 1000);
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`;
};

function drawingName(id: string): string | undefined {
  for (const list of Object.values(useTerminal.getState().drawings)) {
    const d = list.find((x) => x.id === id);
    if (d) return `${d.author === "agent" ? "the agent's" : "your"} ${d.tool}${d.text ? ` "${d.text}"` : ""}`;
  }
  return undefined;
}

/** Bring a token up on a pane: the one already showing it, else the active one. */
function focus(symbol: string) {
  const t = useTerminal.getState();
  const i = t.panes.findIndex((p, j) => j < 4 && chartKey(p.symbol) === symbol);
  if (i >= 0) t.setActivePane(i);
  else t.showToken(t.activePane, symbol);
}

/**
 * Jev's Pulse: what the System 1 layer is seeing across every chart, its one-line take, and the
 * plans it's holding. Plans fire into order cards here; the user confirms and signs.
 */
export function Pulse() {
  const { enabled, narrate, status, watching, events, take, plans, prepared, setEnabled, setNarrate, markRead, clearEvents, removePlan } =
    useJev();
  useEffect(() => markRead(), [events.length, markRead]);

  const armed = plans.filter((p) => p.firedAt === null);
  const fired = plans.filter((p) => p.firedAt !== null);

  return (
    <div className="pulse">
      <div className="pulse-head">
        <span className={`led ${!enabled ? "down" : status === "thinking" ? "connecting" : status === "watching" ? "live" : "armed"}`} />
        <span className="label">
          {!enabled ? "Jev off" : status === "thinking" ? "Jev thinking" : `Jev watching ${watching} chart${watching === 1 ? "" : "s"}`}
        </span>
        <label className="toggle">
          <input type="checkbox" checked={narrate} onChange={(e) => setNarrate(e.target.checked)} disabled={!enabled} /> takes
        </label>
        <button type="button" className="link" onClick={() => setEnabled(!enabled)}>
          {enabled ? "Pause" : "Resume"}
        </button>
        {events.length > 0 && (
          <button type="button" className="link" onClick={clearEvents}>
            Clear
          </button>
        )}
      </div>

      {take && (
        <div className={`jev-take ${take.priority}`}>
          <p>{take.take}</p>
          <small className="muted">
            {take.priority} · {ago(take.at)} ago{take.model ? ` · ${take.model}` : ""}
          </small>
        </div>
      )}

      {(armed.length > 0 || fired.length > 0) && (
        <section className="plans">
          <span className="label">Plans</span>
          <ul>
            {[...fired, ...armed].map((p) => (
              <PlanRow key={p.id} plan={p} onRemove={() => removePlan(p.id)} prepared={prepared[p.id]} />
            ))}
          </ul>
        </section>
      )}

      {events.length === 0 ? (
        <p className="empty">
          Jev reads every chart on screen each tick: crosses of your lines and the agent&rsquo;s, zone entries, volume spikes, RSI
          extremes, breakouts and impulse candles show up here. Draw a level, or ask the chat to &ldquo;buy $20 of SOL if it breaks
          my trendline&rdquo; to arm a plan.
        </p>
      ) : (
        <ul className="pulse-list">
          {events.map((e) => (
            <EventRow key={e.id} e={e} />
          ))}
        </ul>
      )}
    </div>
  );
}

function EventRow({ e }: { e: PulseEvent }) {
  const tone = e.planId ? "act" : e.direction === "up" ? "up" : e.direction === "down" ? "down" : "";
  return (
    <li className={`pulse-row ${e.severity}`}>
      <span className={`led ${tone === "act" ? "connecting" : tone === "up" ? "live" : tone === "down" ? "down" : "armed"}`} />
      <span className="pulse-time num">{ago(e.at)}</span>
      <button type="button" className="pulse-sym" onClick={() => focus(e.symbol)} title="Show this chart">
        {e.symbol} <span className="muted">{e.timeframe}</span>
      </button>
      <span className="pulse-text">
        {e.text}
        {e.planId && <span className="chip">plan fired</span>}
      </span>
      <button
        type="button"
        className="link"
        onClick={() => {
          focus(e.symbol);
          ask(`Jev flagged ${e.symbol} ${e.timeframe}: "${e.text}". What does it mean here, and what would you do?`);
        }}
      >
        Ask
      </button>
    </li>
  );
}

function PlanRow({ plan, prepared, onRemove }: { plan: Plan; prepared: ReturnType<typeof useJev.getState>["prepared"][string] | undefined; onRemove: () => void }) {
  return (
    <li className={plan.firedAt ? "fired" : "pending"}>
      <div className="watch-row">
        <span className={`led ${plan.firedAt ? "connecting" : "armed"}`} />
        <span className="plan-text">{describePlan(plan, drawingName)}</span>
        <span className="chip">{plan.by === "agent" ? "agent" : "you"}</span>
        <button type="button" className="link" onClick={onRemove}>
          {plan.firedAt ? "Dismiss" : "Disarm"}
        </button>
      </div>
      {plan.firedAt && plan.order && (
        <>
          {prepared?.kind === "loading" && <p className="muted">Getting a quote…</p>}
          {prepared?.kind === "ready" && <OrderCard draft={prepared.draft} />}
          {prepared?.kind === "refused" && <p className="order-error">Your risk limits refused the order: {prepared.violations.join(" ")}</p>}
          {prepared?.kind === "error" && <p className="order-error">Couldn&rsquo;t prepare the order ({prepared.message}).</p>}
        </>
      )}
    </li>
  );
}
