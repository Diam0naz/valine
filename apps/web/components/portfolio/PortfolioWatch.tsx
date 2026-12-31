"use client";

import { cachedJson } from "@/lib/offline/fetch";
import { useEffect, useRef } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { usePulse, type PulseEvent } from "@/lib/pulse/store";
import { SOL_MINT, STABLE_MINTS, dangers, entries, exitPlan, paperHoldings, viewFor, type Holding } from "@/lib/portfolio/model";
import { useNetwork } from "@/lib/network-store";
import { usePortfolio } from "@/lib/portfolio/store";
import { useTerminal } from "@/lib/terminal/store";
import { useTrading } from "../trading";
import { notify } from "../pulse/PulseEngine";

const TICK_MS = 60_000;
const WALLET_EVERY_MS = 2 * 60_000;

/** Set when any price or balance in this tick came from the saved copy: such a tick never alerts. */
let staleTick = false;

async function prices(mints: string[]): Promise<Record<string, number>> {
  if (!mints.length) return {};
  const out: Record<string, number> = {};
  for (let i = 0; i < mints.length; i += 50) {
    const r = await cachedJson<{ prices?: Record<string, number> }>(`/api/prices?mints=${mints.slice(i, i + 50).join(",")}`, { source: "Prices" });
    if (r.stale) staleTick = true;
    Object.assign(out, r.data.prices ?? {});
  }
  return out;
}

/**
 * Pulse's protection watch, once a minute: what the portfolio is worth (the wallet when connected,
 * else paper positions), the SOL price, then the danger checks: drawdown from the 24h peak, a crash
 * within the hour, a position far below its entry. On a new danger it alerts in the Pulse and
 * pre-builds the exit plan in the Portfolio tab, so getting out is one review and one signature.
 * It never sells by itself.
 */
export function PortfolioWatch() {
  const { publicKey } = useWallet();
  const { journal, settings } = useTrading();
  const cluster = useNetwork((s) => s.cluster);
  const view = usePortfolio((s) => s.view);
  const address = publicKey?.toBase58() ?? null;
  const ctx = useRef({ address, journal, paper: settings.paper, cluster, view });
  ctx.current = { address, journal, paper: settings.paper, cluster, view };
  const lastWallet = useRef<{ at: number; address: string; cluster: string; holdings: Holding[]; unpriced: Holding[] } | null>(null);
  const tickRef = useRef<() => void>(() => {});

  useEffect(() => {
    let live = true;
    const tick = async () => {
      staleTick = false;
      const { address: addr, journal: j, paper, cluster: net, view: choice } = ctx.current;
      const store = usePortfolio.getState();
      const now = Date.now();
      try {
        // The paper account is priced every tick, whichever view is shown, for its card.
        const pos = paperHoldings(j);
        const pp = await prices(pos.map((x) => x.mint));
        const paperPriced = pos.filter((x) => pp[x.mint]).map((x) => ({ ...x, usd: x.amount * pp[x.mint]! })).sort((a, b) => b.usd - a.usd);
        if (live) store.setPaperPositions(paperPriced.filter((h) => !STABLE_MINTS.has(h.mint)).reduce((sum, h) => sum + h.usd, 0));
        let holdings: Holding[];
        let unpriced: Holding[] = [];
        let source: "wallet" | "paper";
        if (addr && viewFor(choice, net, true) === "wallet") {
          source = "wallet";
          const cached = lastWallet.current;
          if (cached && cached.address === addr && cached.cluster === net && now - cached.at < WALLET_EVERY_MS) {
            // Between wallet reads, reprice the same amounts (Devnet test tokens keep the value they had).
            const p = net === "mainnet" ? await prices(cached.holdings.map((h) => h.mint)) : await prices([SOL_MINT]);
            holdings = cached.holdings.map((h) => ({ ...h, usd: p[h.mint] ? h.amount * p[h.mint]! : h.usd }));
            unpriced = cached.unpriced;
          } else {
            const r = await cachedJson<{ holdings?: Holding[] }>(`/api/wallet?address=${addr}&cluster=${net}`, { source: "Wallet" });
            if (!r.data.holdings) throw new Error("No holdings in the wallet response");
            holdings = r.data.holdings.filter((h) => h.usd > 0);
            unpriced = r.data.holdings.filter((h) => !(h.usd > 0));
            if (r.stale) staleTick = true;
            else lastWallet.current = { at: now, address: addr, cluster: net, holdings, unpriced };
          }
        } else {
          source = "paper";
          holdings = paperPriced;
        }
        const solPrice = (await prices([SOL_MINT]))[SOL_MINT] ?? null;
        if (!live) return;
        const total = holdings.reduce((s, h) => s + h.usd, 0);
        const ent = entries(j, source === "wallet" && !paper ? "live" : "paper");
        store.setSnapshot({ at: now, source, cluster: net, holdings, unpriced, total, entries: ent });
        // Saved numbers can show what you hold, but they don't count as history and can't raise an
        // alarm: a crash or drawdown is only judged on fresh prices.
        if (staleTick) {
          staleTick = false;
          return;
        }
        store.addSamples(total > 0 ? total : null, solPrice, now);
        if (!store.protectOn || !usePulse.getState().enabled) return store.setDangers([]);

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
        const pulse = usePulse.getState();
        const seen = new Set(pulse.events.map((e) => e.key));
        const fresh = found.filter((d) => !seen.has(`risk:${d.key}`));
        if (!fresh.length) return;
        pulse.pushEvents(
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
        // Pre-build the exit: the worst danger decides what it covers. Not for Devnet wallet
        // holdings: test tokens can't be swapped, and a paper fill of them would muddle the paper account.
        const worst = fresh.find((d) => d.severity === "alert") ?? fresh[0]!;
        const plan = exitPlan(holdings, s.protect.exitSharePct, { only: worst.mints });
        if (plan.legs.length && !(source === "wallet" && net === "devnet")) {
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
  }, [address, settings.paper, journal.length, cluster, view]);

  return null;
}
