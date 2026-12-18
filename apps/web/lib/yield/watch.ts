// Pulse's yield watch: pure checks over paper overlays, run on a timer by <YieldWatch/>. Each alert
// has a stable key per condition (and per day for market hours) so it fires once, not every tick.
import type { Signal } from "../pulse/signals";
import { YIELD_RAILS, usMarketOpen, type PaperOverlay, type YieldBook } from "./model.ts";

const fmt = (p: number) => (p >= 100 ? p.toFixed(2) : p.toFixed(4));

export function yieldAlerts(
  overlays: PaperOverlay[],
  marks: Record<string, number>,
  book: YieldBook | null,
  now: Date,
): Signal[] {
  const out: Signal[] = [];
  const bar = Math.floor(now.getTime() / 1000);
  const day = now.toISOString().slice(0, 10);
  const base = (o: PaperOverlay, price: number) => ({ kind: "yield" as const, symbol: o.symbol, timeframe: "overlay", bar, price });
  const marketOpen = usMarketOpen(now);

  for (const o of overlays) {
    const mark = marks[o.mint];
    if (o.liquidationPrice && mark) {
      const away = mark / o.liquidationPrice - 1;
      if (away <= 0) {
        out.push({
          ...base(o, mark),
          key: `yield:liq:${o.id}`,
          severity: "alert",
          direction: "down",
          text: `${o.symbol} at $${fmt(mark)} is through the paper liquidation price $${fmt(o.liquidationPrice)}: a live loan would be liquidated`,
        });
      } else if (away < YIELD_RAILS.liquidationWarn) {
        out.push({
          ...base(o, mark),
          key: `yield:near:${o.id}`,
          severity: "alert",
          direction: "down",
          text: `${o.symbol} is ${(away * 100).toFixed(1)}% above its liquidation price $${fmt(o.liquidationPrice)}: repay or add collateral`,
        });
      }
    }

    const asset = book?.assets.find((a) => a.mint === o.mint);
    if (o.kind === "lend" && asset && o.apy > 0 && asset.supplyApy < o.apy / 2) {
      out.push({
        ...base(o, mark ?? o.entryPrice),
        key: `yield:rate:${o.id}`,
        severity: "notice",
        text: `${o.symbol} lend rate fell to ${(asset.supplyApy * 100).toFixed(3)}% from ${(o.apy * 100).toFixed(3)}% at open`,
      });
    }
    if (o.kind === "borrow_carry" && book?.usdc && asset) {
      const carry = book.usdc.supplyApy - book.usdc.borrowApy;
      if (carry < 0)
        out.push({
          ...base(o, mark ?? o.entryPrice),
          key: `yield:carry:${o.id}:${day}`,
          severity: "notice",
          text: `${o.symbol} carry is negative: USDC earns ${(book.usdc.supplyApy * 100).toFixed(2)}% but costs ${(book.usdc.borrowApy * 100).toFixed(2)}% to borrow`,
        });
      if (!marketOpen)
        out.push({
          ...base(o, mark ?? o.entryPrice),
          key: `yield:closed:${o.id}:${day}`,
          severity: "info",
          text: `US market closed: ${o.symbol} can gap at the open while its loan stays on. No new borrowing until 9:30 ET`,
        });
    }
  }
  return out;
}
