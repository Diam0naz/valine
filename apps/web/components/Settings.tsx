"use client";

import { RISK_BOUNDS, type RiskSettings } from "@valine/risk";
import { useTrading } from "./trading";

const FIELDS: { key: keyof RiskSettings; label: string; unit: string }[] = [
  { key: "maxTradeUsd", label: "Max per trade", unit: "$" },
  { key: "dailyCapUsd", label: "Daily cap", unit: "$" },
  { key: "walletWarnPct", label: "Warn above", unit: "% of wallet" },
];

/** Paper/live switch and risk limits. Paper mode and the limits are on by default. */
export function Settings() {
  const { settings, setRisk, resetRisk, setPaper, setMevGuard, spentToday } = useTrading();
  const { risk, paper } = settings;

  function onPaperChange(next: boolean) {
    if (!next) {
      const ok = window.confirm(
        "Switch to LIVE trading on Solana mainnet?\n\nConfirmed orders will ask your wallet to sign real swaps with real funds. Your risk limits still apply.",
      );
      if (!ok) return;
    }
    setPaper(next);
  }

  return (
    <details className="settings">
      <summary>
        <span className={`mode ${paper ? "paper" : "live"}`}>{paper ? "PAPER" : "LIVE"}</span>
        <span className="num settings-spend" title={`Max $${risk.maxTradeUsd} per trade`}>
          ${spentToday.toFixed(2)} / ${risk.dailyCapUsd} today
        </span>
      </summary>
      <div className="settings-body">
        <p className="label">Risk &amp; mode</p>
        <label className="toggle">
          <input type="checkbox" checked={paper} onChange={(e) => onPaperChange(e.target.checked)} />
          Paper mode (simulated fills, no signing)
        </label>
        <label className="toggle" title="Jev re-quotes with a tighter slippage when Jupiter's is looser than the trade needs, which shrinks what a sandwich can take. Can narrow routing.">
          <input type="checkbox" checked={settings.mevGuard} onChange={(e) => setMevGuard(e.target.checked)} />
          Jev MEV guard (cap slippage at what the quote needs)
        </label>
        {FIELDS.map((f) => (
          <label key={f.key}>
            {f.label}
            <span>
              {f.unit === "$" && "$"}
              <input
                type="number"
                min={RISK_BOUNDS[f.key].min}
                max={RISK_BOUNDS[f.key].max}
                step="any"
                value={risk[f.key]}
                onChange={(e) => e.target.value !== "" && setRisk({ [f.key]: Number(e.target.value) })}
              />
              {f.unit !== "$" && ` ${f.unit}`}
            </span>
          </label>
        ))}
        <button type="button" onClick={resetRisk}>
          Reset to defaults
        </button>
        <p className="muted">Limits apply to paper and live trading separately. The daily cap resets at local midnight.</p>
      </div>
    </details>
  );
}
