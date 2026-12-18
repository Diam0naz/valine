"use client";

import { useEffect, useState } from "react";
import { fmtPrice } from "@/lib/chart/format";
import { sideOk, useLevels } from "@/lib/chart/levels";

/**
 * A price field bound to an order card's level in the shared store: typing moves the chart line,
 * dragging the line updates the field. Wrong values (the wrong side of the price) are kept as typed
 * but not stored, and the field says so.
 */
export function LevelField({
  id,
  kind,
  side,
  entry,
  placeholder,
  disabled,
}: {
  id: string;
  kind: "wrongIf" | "target";
  side: "buy" | "sell";
  entry: number;
  placeholder?: string;
  disabled?: boolean;
}) {
  const value = useLevels((s) => s.cards[id]?.[kind] ?? null);
  const [text, setText] = useState(value === null ? "" : String(value));
  // A drag on the chart (or another field) changed the level: show it.
  useEffect(() => {
    if (value === null) return;
    if (Number(text) !== value) setText(String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const n = Number(text);
  const bad = text.trim() !== "" && (!(n > 0) || !sideOk({ side, entry }, kind, n));
  return (
    <input
      type="number"
      step="any"
      min={0}
      className={`level-field${bad ? " bad" : ""}`}
      value={text}
      placeholder={placeholder ?? (kind === "wrongIf" ? (side === "buy" ? "below now" : "above now") : side === "buy" ? "above now" : "below now")}
      title={bad ? (kind === "wrongIf" ? `For a ${side}, wrong-if goes ${side === "buy" ? "below" : "above"} the price` : `For a ${side}, the target goes ${side === "buy" ? "above" : "below"} the price`) : "Or drag its line on the chart"}
      disabled={disabled}
      onChange={(e) => {
        setText(e.target.value);
        const v = Number(e.target.value);
        const ok = e.target.value.trim() !== "" && v > 0 && sideOk({ side, entry }, kind, v);
        useLevels.getState().set(id, { [kind]: ok ? v : null });
      }}
    />
  );
}

/** Reward per unit of risk: how far the target is, against how far the wrong-if is. */
export function rewardRisk(entry: number, wrongIf: number | null, target: number | null): number | null {
  if (!wrongIf || !target || entry === wrongIf) return null;
  return Math.abs(target - entry) / Math.abs(entry - wrongIf);
}

/** Wrong-if and target side by side, with reward:risk, for a card without coach mode. */
export function LevelInputs({ id, side, entry, disabled }: { id: string; side: "buy" | "sell"; entry: number; disabled?: boolean }) {
  const lv = useLevels((s) => s.cards[id]);
  const rr = lv ? rewardRisk(entry, lv.wrongIf, lv.target) : null;
  return (
    <span className="level-inputs">
      <LevelField id={id} kind="wrongIf" side={side} entry={entry} disabled={disabled} />
      <LevelField id={id} kind="target" side={side} entry={entry} disabled={disabled} />
      <span className="muted num">
        {rr !== null ? `reward:risk ${rr.toFixed(1)}` : lv?.wrongIf ? `wrong if ${fmtPrice(lv.wrongIf)}` : "drag the lines on the chart"}
      </span>
    </span>
  );
}
