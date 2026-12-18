"use client";

import { cachedJson, savedAt } from "@/lib/offline/fetch";
import { useEffect, useRef } from "react";
import { targetNow, type Bar } from "@/lib/lab/engine";
import { buildRule, threeAverageLevels } from "@/lib/lab/rules";
import { useLab, type LiveRule } from "@/lib/lab/store";
import type { OrderDraft } from "@/lib/order-types";
import { usePulse } from "@/lib/pulse/store";
import { useTrading } from "../trading";
import { notify } from "../pulse/PulseEngine";

const EVERY_MS = 30 * 60_000;
/** Ignore target changes smaller than this share of the budget (volatility sizing drifts daily). */
const MIN_CHANGE = 0.1;

/**
 * Pulse's watch over live lab rules. Every half hour (and when one is added) it reads the daily
 * closes, replays the rule to where it stands today, and when its target changes, alerts and prepares
 * an order card for the difference: target × budget. Nothing trades: the card waits for the user's
 * calls and signature. Daily closes only, so a rule acts at most once a day.
 */
export function LiveRuleWatch() {
  const { tradeContext } = useTrading();
  const tradeRef = useRef(tradeContext);
  tradeRef.current = tradeContext;
  const count = useLab((s) => s.live.length);

  useEffect(() => {
    if (!count) return;
    let live = true;
    const check = async (r: LiveRule) => {
      const upd = (patch: Partial<LiveRule>) => live && useLab.getState().updateLive(r.id, patch);
      try {
        const built = buildRule(r.spec);
        if ("error" in built) return upd({ checkedAt: Date.now(), note: built.error });
        const got = await cachedJson<{ bars?: Bar[]; mint?: string }>(`/api/lab/bars?token=${encodeURIComponent(r.mint ?? r.token)}`, { source: "Live rules" });
        const data = got.data;
        if (!data.bars) throw new Error("No history in the response");
        // Saved closes can't move a live rule: it only acts on a fresh daily close.
        if (got.stale) return upd({ checkedAt: Date.now(), note: `Offline: last checked on closes ${savedAt(got.at)}. Waiting for fresh data before acting.` });
        const target = targetNow(data.bars, built.rule);
        if (target === null) return upd({ checkedAt: Date.now(), note: `Only ${data.bars.length} days of history: this rule needs ${built.rule.warmup}.` });
        const lastClose = data.bars[data.bars.length - 1]!.close;
        const isThree = r.spec.kind === "preset" && r.spec.id === "three_averages";
        const levels = isThree ? threeAverageLevels(data.bars) : undefined;
        const prev = r.target;
        upd({ target, lastClose, checkedAt: Date.now(), note: undefined, ...(levels && { levels }) });
        const change = target - (prev ?? 0);
        if (Math.abs(change) < MIN_CHANGE) {
          if (prev === null && target === 0) upd({ note: "The rule is out of the market today: waiting." });
          return;
        }

        const side = change > 0 ? "buy" : "sell";
        const usd = Math.abs(change) * r.budgetUsd;
        const text = `${r.token}: ${r.name} now says ${Math.round(target * 100)}% in (was ${prev === null ? "new" : `${Math.round(prev * 100)}%`}): ${side} about $${usd.toFixed(2)}.`;
        const now = Date.now();
        usePulse.getState().pushEvents([
          { id: `rule:${r.id}:${now}`, key: `rule:${r.id}:${Math.round(target * 100)}:${Math.floor(now / 86_400_000)}`, at: now, kind: "strategy", severity: "notice", symbol: r.token.toUpperCase(), timeframe: "1d", bar: Math.floor(now / 1000), price: lastClose, direction: side === "buy" ? "up" : "down", text },
        ]);
        notify({ id: `rule:${r.id}`, key: `rule:${r.id}:${target}`, at: now, kind: "strategy", severity: "alert", symbol: r.token.toUpperCase(), timeframe: "1d", bar: 0, price: lastClose, text });

        let mint = r.mint ?? data.mint;
        if (!mint) {
          const m = await cachedJson<{ mint?: string }>(`/api/resolve?query=${encodeURIComponent(r.token)}`, { source: "Lookups" }).catch(() => null);
          mint = m?.data.mint;
          if (mint) upd({ mint });
        }
        if (!mint) return upd({ prepared: { kind: "error", message: `Couldn't find ${r.token} on Solana to trade it.` } });

        // Three averages: the average just crossed is where the step is wrong. Other rules: the rule's own exit.
        let wrongIf: number | null = null;
        if (levels) {
          const avgs = Object.values(levels).filter((x): x is number => x !== null);
          const below = avgs.filter((x) => x < lastClose);
          const above = avgs.filter((x) => x > lastClose);
          wrongIf = side === "buy" ? (below.length ? Math.max(...below) : null) : above.length ? Math.min(...above) : null;
        }
        upd({ prepared: { kind: "loading" } });
        const order = side === "buy" ? { side, amountUsd: Math.round(usd * 100) / 100 } : { side, amountTokens: Number((usd / lastClose).toPrecision(8)) };
        const draft = await fetch("/api/order/draft", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            mint,
            order: {
              ...order,
              thesis: `${r.name}: the rule moved to ${Math.round(target * 100)}% in on ${r.token}'s daily close.`,
              invalidation: wrongIf ? `a daily close back ${side === "buy" ? "below" : "above"} ${wrongIf.toPrecision(5)}` : "the rule's own exit fires on a later close",
              invalidationPrice: wrongIf ?? undefined,
            },
            trade: tradeRef.current(),
          }),
        });
        const d = (await draft.json()) as { draft?: OrderDraft; refused?: boolean; violations?: string[]; error?: string };
        upd({
          prepared: d.draft ? { kind: "ready", draft: d.draft } : d.refused ? { kind: "refused", violations: d.violations ?? [] } : { kind: "error", message: d.error ?? "Couldn't build the order" },
        });
      } catch (e) {
        upd({ checkedAt: Date.now(), note: `Check failed: ${e instanceof Error ? e.message : "network"}` });
      }
    };
    const all = () => useLab.getState().live.forEach((r) => void check(r));
    all();
    const t = setInterval(all, EVERY_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [count]);

  return null;
}
