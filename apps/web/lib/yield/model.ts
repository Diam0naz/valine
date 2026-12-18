// The yield layer (docs/yield-layer.md): for a tokenized-stock position, what it could earn while
// you hold your view, on the overlay ladder from lowest risk up. Pure math over a rate book the
// server reads live from Kamino's xStocks market. Shared by the server, the browser and the tests.
//
// Ladder: 1 lend the tokens, 2 covered call, 3 cash-secured put, 4 borrow USDC against the stock
// and supply it. Options (2, 3) show as unavailable: no Solana venue quoting options on xStocks was
// verified when this was built. Nothing here executes; overlays are simulated in paper mode.

export interface YieldAsset {
  symbol: string;
  mint: string;
  reserve: string;
  /** Decimal APYs: 0.0412 = 4.12%. */
  supplyApy: number;
  borrowApy: number;
  supplyUsd: number;
  borrowUsd: number;
  /** Terms for borrowing USDC with this token as collateral; null when the market doesn't allow it. */
  usdcMaxLtv: number | null;
  usdcLiquidationLtv: number | null;
}

export interface YieldBook {
  at: string;
  venue: "Kamino";
  market: string;
  marketName: string;
  usdc: { supplyApy: number; borrowApy: number; reserve: string } | null;
  assets: YieldAsset[];
  /** USD prices by mint, when the server could fetch them. */
  prices: Record<string, number>;
}

export type OverlayKind = "lend" | "covered_call" | "cash_put" | "borrow_carry";
export const OVERLAY_KINDS = ["lend", "covered_call", "cash_put", "borrow_carry"] as const satisfies readonly OverlayKind[];

export const YIELD_RAILS = {
  /** Borrow at most this share of the liquidation LTV: room for a gap down before liquidation. */
  ltvShareOfLiquidation: 0.5,
  /** Overlays may cover at most this share of the wallet. */
  maxOverlayShare: 0.5,
  /** Warn when price is this close (fraction) to the liquidation price. */
  liquidationWarn: 0.15,
};

export interface Overlay {
  kind: OverlayKind;
  rung: 1 | 2 | 3 | 4;
  title: string;
  available: boolean;
  /** Why it can't be used now (no venue, market closed, not allowed as collateral). */
  blocked?: string;
  /** Yield on the position value, decimal; null when unknown. Can be negative. */
  apy: number | null;
  incomeUsdYear: number | null;
  giveUp: string;
  worstCase: string;
  wrongIf: string;
  /** borrow_carry only */
  ltv?: number;
  borrowUsd?: number;
  liquidationPrice?: number;
}

const pct = (x: number) => `${(x * 100).toFixed(2)}%`;
const usd = (x: number) => `$${x.toLocaleString("en-US", { maximumFractionDigits: x >= 100 ? 0 : 2 })}`;

/** Price at which a USDC loan against this collateral gets liquidated (debt held constant). */
export function liquidationPrice(price: number, ltv: number, liquidationLtv: number): number {
  return liquidationLtv > 0 ? (price * ltv) / liquidationLtv : Infinity;
}

/** The default borrow LTV Pulse suggests: half of the liquidation LTV, never above the market max. */
export function safeLtv(asset: Pick<YieldAsset, "usdcMaxLtv" | "usdcLiquidationLtv">): number | null {
  if (!asset.usdcMaxLtv || !asset.usdcLiquidationLtv) return null;
  return Math.min(asset.usdcMaxLtv, asset.usdcLiquidationLtv * YIELD_RAILS.ltvShareOfLiquidation);
}

/**
 * Is the US stock market open (regular session, Mon-Fri 9:30-16:00 New York)? Holidays are not
 * modelled. Tokenized stocks trade 24/7 but their oracles follow the real market, so new
 * borrowing is blocked outside the session (weekend and overnight gaps can't be hedged).
 */
export function usMarketOpen(now: Date): boolean {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "numeric", hourCycle: "h23" })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  if (parts.weekday === "Sat" || parts.weekday === "Sun") return false;
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  return minutes >= 9 * 60 + 30 && minutes < 16 * 60;
}

const NO_OPTIONS = "No Solana venue quoting options on xStocks has been verified yet, so there is no live premium to show.";

/** The overlay ladder for a position of `positionUsd` in `asset` at `price`. */
export function overlaysFor(
  asset: YieldAsset,
  book: Pick<YieldBook, "usdc">,
  positionUsd: number,
  price: number,
  opts: { ltv?: number; now?: Date } = {},
): Overlay[] {
  const now = opts.now ?? new Date();
  const lend: Overlay = {
    kind: "lend",
    rung: 1,
    title: `Lend ${asset.symbol} on Kamino`,
    available: true,
    apy: asset.supplyApy,
    incomeUsdYear: positionUsd * asset.supplyApy,
    giveUp: "Nothing on price: you keep the full upside and downside.",
    worstCase: "Smart-contract or oracle failure at the lending market; withdrawals wait if every token is lent out.",
    wrongIf: `the supply APY (now ${pct(asset.supplyApy)}) is too small to be worth the protocol risk${asset.supplyApy < 0.005 ? ", which it is today: few people borrow stock tokens" : ""}.`,
  };
  const call: Overlay = {
    kind: "covered_call",
    rung: 2,
    title: `Sell covered calls on ${asset.symbol}`,
    available: false,
    blocked: NO_OPTIONS,
    apy: null,
    incomeUsdYear: null,
    giveUp: "Upside above the strike until expiry.",
    worstCase: "The stock rallies past the strike and your gains are capped; settlement or counterparty risk at the venue.",
    wrongIf: "a big move up is likely before expiry (earnings, news).",
  };
  const put: Overlay = {
    kind: "cash_put",
    rung: 3,
    title: `Sell cash-secured puts on ${asset.symbol}`,
    available: false,
    blocked: NO_OPTIONS,
    apy: null,
    incomeUsdYear: null,
    giveUp: "The cash stays locked until expiry.",
    worstCase: "The stock falls below the strike and you must buy it there.",
    wrongIf: "you wouldn't be happy owning it at the strike.",
  };

  const carry: Overlay = {
    kind: "borrow_carry",
    rung: 4,
    title: `Borrow USDC against ${asset.symbol} and supply it`,
    available: false,
    apy: null,
    incomeUsdYear: null,
    giveUp: "Nothing on price, until the loan is in danger.",
    worstCase: "",
    wrongIf: "",
  };
  const suggested = safeLtv(asset);
  if (suggested === null || !book.usdc || !asset.usdcLiquidationLtv || !asset.usdcMaxLtv) {
    carry.blocked = `${asset.symbol} can't be used as collateral for USDC in this market.`;
    carry.worstCase = "—";
    carry.wrongIf = "—";
  } else {
    const ltv = Math.min(opts.ltv ?? suggested, asset.usdcMaxLtv);
    const borrowUsd = positionUsd * ltv;
    const spread = book.usdc.supplyApy - book.usdc.borrowApy;
    const liq = liquidationPrice(price, ltv, asset.usdcLiquidationLtv);
    carry.ltv = ltv;
    carry.borrowUsd = borrowUsd;
    carry.liquidationPrice = liq;
    carry.incomeUsdYear = borrowUsd * spread;
    carry.apy = positionUsd > 0 ? carry.incomeUsdYear / positionUsd : null;
    carry.worstCase = `${asset.symbol} falls ${pct(1 - liq / price)} to ${usd(liq)} and the loan is liquidated with a penalty; weekend and overnight gaps can jump straight past it.`;
    carry.wrongIf = `borrowing USDC (${pct(book.usdc.borrowApy)}) costs more than supplying it earns (${pct(book.usdc.supplyApy)})${spread < 0 ? ": true today, so this loses money" : ""}.`;
    const open = usMarketOpen(now);
    if (!open) carry.blocked = "The US stock market is closed: no new borrowing until it opens (oracle gaps).";
    else if (spread <= 0) carry.blocked = `Negative carry today: USDC costs ${pct(book.usdc.borrowApy)} to borrow and earns ${pct(book.usdc.supplyApy)}.`;
    carry.available = open && spread > 0;
  }
  return [lend, call, put, carry];
}

/* ---------------------------------------------------- paper overlays */

export interface PaperOverlay {
  id: string;
  kind: OverlayKind;
  symbol: string;
  mint: string;
  positionUsd: number;
  entryPrice: number;
  /** Yield on the position value at open, decimal (can be negative). */
  apy: number;
  ltv?: number;
  borrowUsd?: number;
  liquidationPrice?: number;
  openedAt: number;
}

const YEAR_MS = 365 * 24 * 3600 * 1000;

/** Spot move vs overlay income, kept apart as the journal should. */
export function overlayPnl(o: PaperOverlay, mark: number | null, now = Date.now()) {
  const income = (o.positionUsd * o.apy * Math.max(0, now - o.openedAt)) / YEAR_MS;
  const spot = mark !== null && o.entryPrice > 0 ? o.positionUsd * (mark / o.entryPrice - 1) : null;
  const toLiquidation = o.liquidationPrice && mark ? mark / o.liquidationPrice - 1 : null;
  return { income, spot, toLiquidation };
}

/** An overlay ladder the agent asked the browser to show for a position (rendered as a card). */
export interface OverlayRequest {
  id: string;
  token: string;
  positionUsd: number;
  ltv?: number;
  kind?: OverlayKind;
}
