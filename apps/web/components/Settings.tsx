"use client";

import { LADDER, LADDER_STEPS, RISK_BOUNDS, formatUsd, ladderSettings, usdToMicros, type LadderStep, type RiskSettings } from "@valine/risk";
import { useTrading } from "./trading";

const FIELDS: { key: keyof RiskSettings; label: string; unit: string }[] = [
  { key: "maxTradeUsd", label: "Max per trade", unit: "$" },
  { key: "dailyLossCapUsd", label: "Daily loss cap", unit: "$" },
  { key: "drawdownStopUsd", label: "Drawdown stop", unit: "$" },
  { key: "walletWarnPct", label: "Warn above", unit: "% of wallet" },
];

const range = (r: { low: number; high: number } | null) => (r ? `${Math.round(r.low * 100)}–${Math.round(r.high * 100)}%` : "no closed trades yet");

/** The go-live ladder, risk limits, the drawdown stop and the MEV guard. Paper and the limits are on by default. */
export function Settings() {
  const { settings, setRisk, resetRisk, setStep, setMevGuard, today, limits, ladder, ladderNote, drawdown, resumeDrawdown, cluster } = useTrading();
  const { risk, paper, step } = settings;
  const stopped = drawdown.drawdown >= usdToMicros(limits.drawdownStopUsd);

  function pick(next: LadderStep) {
    if (next === step) return;
    if (next < step) return setStep(next); // stepping down is always allowed
    if (next !== step + 1 || ladder.canStepUp !== next) return;
    const at = ladderSettings(risk, next);
    const ok = window.confirm(
      `Step up to "${LADDER[next].name}"?\n\nConfirmed orders will ask your wallet to sign real swaps on Solana Mainnet with real funds (once you switch to Mainnet in the Portfolio), at $${at.maxTradeUsd} per trade and a $${at.dailyLossCapUsd} daily loss cap. Every order still needs your Confirm and your signature.`,
    );
    if (ok) setStep(next);
  }

  function resume() {
    const ok = window.confirm(
      `Resume trading after the drawdown stop?\n\nYou're ${formatUsd(drawdown.drawdown)} below your best point. Resuming starts the count again from now. Your other limits still apply.`,
    );
    if (ok) resumeDrawdown();
  }

  return (
    <details className="settings">
      <summary>
        <span className={`mode ${paper ? "paper" : "live"}`}>{paper ? "PAPER" : step === 1 ? "LIVE · SMALL" : "LIVE"}</span>
        <span className="num settings-spend" title={`Max $${limits.maxTradeUsd} per trade`}>
          {formatUsd(today.loss)} lost / ${limits.dailyLossCapUsd} cap today
        </span>
      </summary>
      <div className="settings-body">
        <p className="label">Go-live ladder</p>
        <div className="ladder">
          <div className="ladder-steps" role="radiogroup" aria-label="Go-live step">
            {LADDER_STEPS.map((s) => {
              const reachable = s <= step || (s === step + 1 && ladder.canStepUp === s);
              return (
                <button
                  key={s}
                  type="button"
                  role="radio"
                  aria-checked={s === step}
                  className={`ladder-step${s === step ? " on" : ""}${reachable ? "" : " locked"}`}
                  disabled={!reachable}
                  onClick={() => pick(s)}
                  title={LADDER[s].note}
                >
                  {LADDER[s].name}
                </button>
              );
            })}
          </div>
          <p className="muted">
            {LADDER[step].note} Paper win rate, likely range: {range(ladder.paperRange)}
            {step > 0 && <> · live at this step: {range(ladder.liveRange)}</>}.
          </p>
          {ladder.missing.length > 0 && <p className="muted">The next step unlocks after {ladder.missing.join(", ")}.</p>}
          {ladder.canStepUp !== null && <p className="muted">&ldquo;{LADDER[ladder.canStepUp].name}&rdquo; is unlocked. It starts only when you choose it.</p>}
          {ladderNote && <p className="ladder-note">{ladderNote}</p>}
          {cluster === "devnet" && step > 0 && (
            <p className="ladder-note">You're on Devnet, so every order stays paper. Switch to Mainnet in the Portfolio to trade at this step.</p>
          )}
        </div>

        <p className="label">Risk</p>
        <label className="toggle" title="Pulse re-quotes with a tighter slippage when Jupiter's is looser than the trade needs, which shrinks what a sandwich can take. Can narrow routing.">
          <input type="checkbox" checked={settings.mevGuard} onChange={(e) => setMevGuard(e.target.checked)} />
          Pulse MEV guard (cap slippage at what the quote needs)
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
        <p className={stopped ? "dd-stop" : "muted"}>
          {formatUsd(drawdown.drawdown)} below your best point (stop at ${limits.drawdownStopUsd}).
          {stopped && " New trades are paused; exits still work."}
        </p>
        {stopped && (
          <button type="button" onClick={resume}>
            Resume trading
          </button>
        )}
        <button type="button" onClick={resetRisk}>
          Reset limits to defaults
        </button>
        <p className="muted">
          Limits apply to paper and live trading separately; at the small live step every dollar limit is a tenth of what you set. The daily loss cap
          counts today&apos;s realized losses plus open losses on today&apos;s buys, and resets at local midnight. The drawdown stop counts from your best
          point since you last resumed. A price over 60 seconds old is refused.
        </p>
      </div>
    </details>
  );
}
