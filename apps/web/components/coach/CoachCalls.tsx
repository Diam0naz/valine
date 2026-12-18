"use client";

import { LevelField, rewardRisk } from "../chart/LevelInputs";
import { useLevels } from "@/lib/chart/levels";
import { fmtPrice } from "@/lib/chart/format";
import { useEffect, useMemo, useState } from "react";
import { checkPlan, sizeFromRisk, type CoachRecord, type ContextChoice } from "@/lib/coach/process";
import { todaysContext, useCoach } from "@/lib/coach/store";
import type { OrderDraft } from "@/lib/order-types";
import { ask } from "../Chat";
import { useTrading } from "../trading";

export interface CoachResult {
  ready: boolean;
  thesis: string;
  wrongIf: number | null;
  record: CoachRecord | null;
}

const CONTEXT: { id: ContextChoice; label: string }[] = [
  { id: "trade", label: "Trade" },
  { id: "smaller", label: "Smaller" },
  { id: "sit_out", label: "Sit out" },
];
const RISKS = [0.5, 1, 2];
const usd = (x: number) => `$${x.toLocaleString("en-US", { maximumFractionDigits: x >= 100 ? 0 : 2 })}`;

/**
 * Your 20%, on the order card: the four calls only you make before a trade. The app has done the
 * rest (quote, route, MEV, limits) and offers its suggestions here, but the calls are yours:
 * you may adopt the agent's thesis or stop, and it's noted which.
 */
export function CoachCalls({ draft, price, onChange, disabled }: { draft: OrderDraft; price: number; onChange: (r: CoachResult) => void; disabled?: boolean }) {
  const coach = useCoach();
  const { walletUsd, settings } = useTrading();
  const context = todaysContext(coach.context);
  const [thesis, setThesis] = useState("");
  const [adopted, setAdopted] = useState(false);
  // Wrong-if and target are shared with the chart's draggable lines (lib/chart/levels).
  const level = useLevels((st) => st.cards[draft.id]);
  const [riskPct, setRiskPct] = useState(coach.riskPct);
  const wrongIf = level?.wrongIf ?? null;
  const rr = rewardRisk(price, wrongIf, level?.target ?? null);

  const account = !settings.paper && walletUsd ? walletUsd : coach.paperAccountUsd;
  const smaller = context === "smaller" ? 0.5 : 1;
  const plan = wrongIf && wrongIf > 0 ? sizeFromRisk({ accountUsd: account, riskPct: riskPct * smaller, entry: price, wrongIf, maxTradeUsd: settings.risk.maxTradeUsd }) : null;
  const issues = useMemo(
    () => checkPlan({ side: draft.side, entry: price, wrongIf, thesis, riskPct, context }),
    [draft.side, price, wrongIf, thesis, riskPct, context],
  );
  const blocks = issues.filter((i) => i.level === "block");
  const over = plan && draft.usd > plan.usd * 1.1;

  useEffect(() => {
    onChange({
      ready: blocks.length === 0,
      thesis: thesis.trim(),
      wrongIf,
      record:
        context && wrongIf
          ? { context, ownThesis: !adopted, wrongIf, riskPct: riskPct * smaller, plannedUsd: plan ? plan.usd : null }
          : null,
    });
    // onChange is a fresh closure each render; the values listed are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocks.length, thesis, wrongIf, adopted, riskPct, context, plan?.usd]);

  return (
    <div className="coach-calls">
      <div className="coach-calls-head">
        <span className="label">Your 20%</span>
        <span className="muted">the app did the rest: data, quote, route, MEV, limits</span>
      </div>

      <div className="coach-call">
        <span className="coach-n">1</span>
        <span className="coach-q">Context: trade today?</span>
        <span className="coach-seg">
          {CONTEXT.map((c) => (
            <button key={c.id} type="button" className={context === c.id ? "on" : ""} onClick={() => coach.setContext(c.id)} disabled={disabled}>
              {c.label}
            </button>
          ))}
        </span>
        <button type="button" className="link" onClick={() => ask("Give me today's context read: Fear & Greed, SOL's trend, what CT is fixated on, and any Pulse alerts. Should I trade normally, smaller, or sit out? Explain, then let me decide.")}>
          read
        </button>
      </div>

      <div className="coach-call col">
        <span className="coach-row">
          <span className="coach-n">2</span>
          <span className="coach-q">Thesis: what do you expect, and why?</span>
          {draft.thesis && !thesis && (
            <button
              type="button"
              className="link"
              onClick={() => {
                setThesis(draft.thesis);
                setAdopted(true);
              }}
              disabled={disabled}
            >
              adopt the agent&rsquo;s
            </button>
          )}
          {adopted && <span className="chip">adopted</span>}
        </span>
        <textarea
          rows={2}
          value={thesis}
          maxLength={400}
          disabled={disabled}
          placeholder={draft.thesis ? `In your words. The agent's: "${draft.thesis}"` : "I expect … because …"}
          onChange={(e) => {
            setThesis(e.target.value);
            if (adopted && e.target.value !== draft.thesis) setAdopted(false);
          }}
        />
      </div>

      <div className="coach-call">
        <span className="coach-n">3</span>
        <span className="coach-q">Wrong if price reaches</span>
        <LevelField id={draft.id} kind="wrongIf" side={draft.side} entry={price} disabled={disabled} />
        {draft.invalidationPrice && wrongIf === null ? (
          <button type="button" className="link" onClick={() => useLevels.getState().set(draft.id, { wrongIf: draft.invalidationPrice! })} disabled={disabled}>
            use suggested {fmtPrice(draft.invalidationPrice)}
          </button>
        ) : null}
        <span className="muted num">now {fmtPrice(price)} · or drag the line on the chart</span>
      </div>
      <div className="coach-call">
        <span className="coach-n">+</span>
        <span className="coach-q">Target (optional)</span>
        <LevelField id={draft.id} kind="target" side={draft.side} entry={price} disabled={disabled} />
        {rr !== null && <span className={`num ${rr >= 2 ? "up" : rr < 1 ? "warn" : "muted"}`}>reward:risk {rr.toFixed(1)}{rr < 1 ? ": you risk more than you aim to make" : ""}</span>}
      </div>

      <div className="coach-call">
        <span className="coach-n">4</span>
        <span className="coach-q">Risk</span>
        <span className="coach-seg">
          {RISKS.map((r) => (
            <button key={r} type="button" className={riskPct === r ? "on" : ""} onClick={() => setRiskPct(r)} disabled={disabled}>
              {r}%
            </button>
          ))}
        </span>
        <span className="muted num">
          of {usd(account)}
          {context === "smaller" && ", halved"}
        </span>
        {plan && (
          <span className={`num ${over ? "warn" : "up"}`}>
            → size {usd(plan.usd)}
            {plan.capped && " (your max)"}, lose {usd(plan.riskUsd)} if wrong
          </span>
        )}
      </div>
      {over && plan && (
        <p className="order-warning">
          This card is {usd(draft.usd)}, over your plan of {usd(plan.usd)}.{" "}
          <button type="button" className="link" onClick={() => ask(`${draft.side === "buy" ? "Buy" : "Sell"} $${plan.usd} of ${draft.symbol} instead.`)}>
            Ask for {usd(plan.usd)}
          </button>
        </p>
      )}
      {issues.map((i) => (
        <p key={i.text} className={i.level === "block" ? "coach-block" : "coach-warn"}>
          {i.level === "block" ? "○" : "△"} {i.text}
        </p>
      ))}
      <p className="muted coach-foot">
        Call 5 comes later: review it in your journal. Coach mode can be turned off in Settings.
      </p>
    </div>
  );
}
