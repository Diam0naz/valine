"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTerminal } from "@/lib/terminal/store";
import { fmtCompact, fmtPercent, fmtPrice } from "@/lib/chart/format";
import { binancePair, useSparkline, useTickers } from "@/lib/chart/market";
import type { Ticker } from "@/lib/chart/binance";

type SortKey = "symbol" | "last" | "change";

/** Live 24h prices for the tokens you follow (the agent can edit the list too). Click a row to chart it. */
export function Watchlist() {
  const list = useTerminal((s) => s.watchlist);
  const setList = useTerminal((s) => s.setWatchlist);
  const active = useTerminal((s) => s.panes[s.activePane]?.symbol ?? "");
  const onSelect = (base: string) => {
    const t = useTerminal.getState();
    t.showToken(t.activePane, base);
  };
  const tickers = useTickers(list.map(binancePair));
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 } | null>(null);
  const [adding, setAdding] = useState("");
  const [addError, setAddError] = useState<string | null>(null);

  let rows = list.map((base) => ({ base, t: tickers[binancePair(base)] }));
  if (sort) {
    const val = (r: (typeof rows)[number]) =>
      sort.key === "last" ? (r.t?.last ?? -Infinity) : (r.t?.changePct ?? -Infinity);
    rows = [...rows].sort((a, b) =>
      sort.key === "symbol" ? a.base.localeCompare(b.base) * sort.dir : (val(a) - val(b)) * sort.dir,
    );
  }

  function toggleSort(key: SortKey) {
    setSort((cur) => (cur?.key !== key ? { key, dir: key === "symbol" ? 1 : -1 } : cur.dir === -1 ? { key, dir: 1 } : null));
  }

  function onAdd(e: FormEvent) {
    e.preventDefault();
    const base = adding.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!base) return;
    if (list.includes(base)) {
      setAddError(`${base} is already on the list.`);
      return;
    }
    setList([...list, base]);
    setAdding("");
    setAddError(null);
  }

  return (
    <div className="watchlist">
      <div className="wl-head">
        <SortButton label="Token" k="symbol" sort={sort} onSort={toggleSort} />
        <span />
        <SortButton label="Last" k="last" sort={sort} onSort={toggleSort} right />
        <SortButton label="24h" k="change" sort={sort} onSort={toggleSort} right />
      </div>
      <div className="wl-rows">
        {rows.map(({ base, t }) => (
          <Row
            key={base}
            base={base}
            t={t}
            active={base === active.toUpperCase()}
            onSelect={() => onSelect(base)}
            onRemove={() => setList(list.filter((b) => b !== base))}
          />
        ))}
        {list.length === 0 && <p className="empty">Nothing on the list. Add a token below.</p>}
      </div>
      <form className="wl-add" onSubmit={onAdd}>
        <input
          value={adding}
          onChange={(e) => {
            setAdding(e.target.value);
            setAddError(null);
          }}
          placeholder="+ Add token, e.g. BONK"
          aria-label="Add token"
          maxLength={12}
        />
      </form>
      {addError && <p className="wl-error">{addError}</p>}
    </div>
  );
}

function SortButton({
  label,
  k,
  sort,
  onSort,
  right,
}: {
  label: string;
  k: SortKey;
  sort: { key: SortKey; dir: 1 | -1 } | null;
  onSort: (k: SortKey) => void;
  right?: boolean;
}) {
  const on = sort?.key === k;
  return (
    <button type="button" className={`label sort${on ? " on" : ""}${right ? " right" : ""}`} onClick={() => onSort(k)}>
      {label}
      {on && (sort.dir === 1 ? " ↑" : " ↓")}
    </button>
  );
}

function Row({
  base,
  t,
  active,
  onSelect,
  onRemove,
}: {
  base: string;
  t: Ticker | undefined;
  active: boolean;
  onSelect: () => void;
  onRemove: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const prev = useRef<number | null>(null);
  // Tint the row on each tick, fading out over ~400ms.
  useEffect(() => {
    if (!t) return;
    const el = ref.current;
    if (el && prev.current !== null && t.last !== prev.current) {
      el.classList.remove("flash-up", "flash-down");
      void el.offsetWidth; // restart the animation
      el.classList.add(t.last > prev.current ? "flash-up" : "flash-down");
    }
    prev.current = t.last;
  }, [t]);
  const up = (t?.changePct ?? 0) >= 0;
  const tone = t ? (up ? "up" : "down") : "";

  return (
    <div
      ref={ref}
      role="button"
      tabIndex={0}
      className={`wl-row${active ? " active" : ""}`}
      onClick={onSelect}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onSelect())}
      title={t ? `${base}/USDT · 24h vol $${fmtCompact(t.quoteVolume)}` : `${base}: no Binance market`}
    >
      <span className="wl-sym">
        {base}
        <button
          type="button"
          className="wl-remove"
          aria-label={`Remove ${base}`}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        >
          ×
        </button>
      </span>
      <Sparkline pair={binancePair(base)} up={up} />
      <span className="num wl-last">{t ? fmtPrice(t.last) : "—"}</span>
      <span className={`num wl-chg ${tone}`}>{t ? fmtPercent(t.changePct) : ""}</span>
    </div>
  );
}

function Sparkline({ pair, up }: { pair: string; up: boolean }) {
  const closes = useSparkline(pair);
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !closes || closes.length < 2) return;
    const dpr = window.devicePixelRatio || 1;
    const w = 48;
    const h = 16;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const min = Math.min(...closes);
    const range = Math.max(...closes) - min || 1;
    ctx.strokeStyle = getComputedStyle(canvas).getPropertyValue(up ? "--tk-up" : "--tk-down").trim();
    ctx.lineWidth = 1;
    ctx.beginPath();
    closes.forEach((v, i) => {
      const x = (i / (closes.length - 1)) * (w - 2) + 1;
      const y = h - 2 - ((v - min) / range) * (h - 4);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }, [closes, up]);
  return <canvas ref={ref} className="spark" style={{ width: 48, height: 16 }} aria-hidden />;
}
