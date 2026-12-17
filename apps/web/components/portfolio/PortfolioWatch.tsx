"use client";

import { useEffect, useRef } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useJev, type PulseEvent } from "@/lib/jev/store";
import { SOL_MINT, dangers, entries, exitPlan, paperHoldings, type Holding } from "@/lib/portfolio/model";
import { usePortfolio } from "@/lib/portfolio/store";
import { useTerminal } from "@/lib/terminal/store";
import { useTrading } from "../trading";
import { notify } from "../jev/JevEngine";

const TICK_MS = 60_000;
const WALLET_EVERY_MS = 2 * 60_000;

async function prices(mints: string[]): Promise<Record<string, number>> {
  if (!mints.length) return {};
  const out: Record<string, number> = {};
  for (let i = 0; i < mints.length; i += 50) {
    const r = await fetch(`/api/prices?mints=${mints.slice(i, i + 50).join(",")}`);
    const d = (await r.json()) as { prices?: Record<string, number> };
    Object.assign(out, d.prices ?? {});
  }
  return out;
}

/**
 * Jev's protection watch, once a minute: what the portfolio is worth (the wallet when connected,
 * else paper positions), the SOL price, then the danger checks: drawdown from the 24h peak, a crash
 * within the hour, a position far below its entry. On a new danger it alerts in the Pulse and
 * pre-builds the exit plan in the Portfolio tab, so getting out is one review and one signature.
 * It never sells by itself.
 */
export function PortfolioWatch() {
  const { publicKey } = useWallet();
  const { journal, settings } = useTrading();
  const address = publicKey?.toBase58() ?? null;
  const ctx = useRef({ address, journal, paper: settings.paper });
  ctx.current = { address, journal, paper: settings.paper };
  const lastWallet = useRef<{ at: number; address: string; holdings: Holding[] } | null>(null);
  const tickRef = useRef<() => void>(() => {});

  useEffect(() => {
    let live = true;
    const tick = async () => {
      const { address: addr, journal: j, paper } = ctx.current;
      const store = usePortfolio.getState();
      const now = Date.now();
      try {
        let holdings: Holding[];
        let source: "wallet" | "paper";
        if (addr) {
          source = "wallet";
          const cached = lastWallet.current;
          if (cached && cached.address === addr && now - cached.at < WALLET_EVERY_MS) {
            // Between wallet reads, reprice the same amounts.
            const p = await prices(cached.holdings.map((h) => h.mint));
            holdings = cached.holdings.map((h) => ({ ...h, usd: p[h.mint] ? h.amount * p[h.mint]! : h.usd }));
          } else {
            const r = await fetch(`/api/wallet?address=${addr}`);
            const d = (await r.json()) as { holdings?: Holding[]; error?: string };
            if (!r.ok || !d.holdings) throw new Error(d.error ?? `HTTP ${r.status}`);
            holdings = d.holdings;
            lastWallet.current = { at: now, address: addr, holdings };
          }
        } else {
          source = "paper";
          const pos = paperHoldings(j);
          const p = await prices(pos.map((x) => x.mint));
          holdings = pos.filter((x) => p[x.mint]).map((x) => ({ ...x, usd: x.amount * p[x.mint]! })).sort((a, b) => b.usd - a.usd);
        }
        const solPrice = (await prices([SOL_MINT]))[SOL_MINT] ?? null;
        if (!live) return;
        const total = holdings.reduce((s, h) => s + h.usd, 0);
        const ent = entries(j, source === "wallet" && !paper ? "live" : "paper");
        store.setSnapshot({ at: now, source, holdings, total, entries: ent });
        store.addSamples(total > 0 ? total : null, solPrice, now);
        if (!store.protectOn || !useJev.getState().enabled) return store.setDangers([]);

        const s = usePortfolio.getState();
        const found = dangers(
          {
            now,
            value: s.value,
            sol: s.sol,
            positions: holdings.filter((h) => ent[h.mint]).map((h) => ({ mint: h.mint, symbol: h.symbol, entry: ent[h.mint]!, price: h.usd / h.amount, usd: h.usd })),
          },
          s.protect,
        );
        s.setDangers(found);
        const jev = useJev.getState();
        const seen = new Set(jev.events.map((e) => e.key));
        const fresh = found.filter((d) => !seen.has(`risk:${d.key}`));
        if (!fresh.length) return;
        jev.pushEvents(
          fresh.map<PulseEvent>((d) => ({
            id: `risk:${d.key}:${now}`,
            key: `risk:${d.key}`,
            at: now,
            kind: "risk",
            severity: d.severity,
            symbol: d.kind === "position" ? d.text.split(" ")[0]! : "PORTFOLIO",
            timeframe: d.kind,
            bar: Math.floor(now / 1000),
            price: total,
            direction: "down",
            text: d.text,
          })),
        );
        // Pre-build the exit: the worst danger decides what it covers.
        const worst = fresh.find((d) => d.severity === "alert") ?? fresh[0]!;
        const plan = exitPlan(holdings, s.protect.exitSharePct, { only: worst.mints });
        if (plan.legs.length) {
          s.setPending({ ...plan, why: worst.text, at: now });
          if (worst.severity === "alert") {
            const t = useTerminal.getState();
            t.setOpen("activity", true);
            t.setActivityTab("portfolio");
          }
        }
        fresh.filter((d) => d.severity === "alert").forEach((d) =>
          notify({ id: d.key, key: d.key, at: now, kind: "risk", severity: "alert", symbol: "Protect", timeframe: d.kind, bar: 0, price: total, text: `${d.text}. An exit to USDC is ready to review.` }),
        );
      } catch (e) {
        console.warn("[portfolio]", e instanceof Error ? e.message : e);
      }
    };
    tickRef.current = () => void tick();
    void tick();
    const t = setInterval(() => void tick(), TICK_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);

  // A new wallet, mode or fill: read again now rather than at the next tick.
  useEffect(() => {
    lastWallet.current = null;
    tickRef.current();
  }, [address, settings.paper, journal.length]);

  return null;
}
