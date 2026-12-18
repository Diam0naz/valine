// "Did my trades beat simply holding SOL?" For each filled buy, its return since entry against SOL's
// return over the same span. The benchmark every strategy in the AI trading contest had to beat.
// Pure: the Coach tab passes the journal, current prices and SOL's daily closes.

export interface VsHold {
  trades: number;
  /** average return of the buys since entry, decimal */
  mine: number;
  /** average SOL return over the same spans */
  hold: number;
  /** buys that did better than holding SOL would have */
  beat: number;
}

export function vsHold(
  buys: readonly { at: number; mint?: string; entryPrice?: number }[],
  marks: Readonly<Record<string, number>>,
  sol: readonly { time: number; close: number }[],
  solNow: number,
): VsHold | null {
  const rows: { mine: number; hold: number }[] = [];
  for (const b of buys) {
    const mark = b.mint ? marks[b.mint] : undefined;
    if (!b.entryPrice || !mark) continue;
    // SOL's close on the day of the buy (the last daily bar that opened before it)
    let then: number | undefined;
    for (const c of sol) if (c.time * 1000 <= b.at) then = c.close;
    if (!then) continue;
    rows.push({ mine: mark / b.entryPrice - 1, hold: solNow / then - 1 });
  }
  if (!rows.length) return null;
  const avg = (k: "mine" | "hold") => rows.reduce((a, r) => a + r[k], 0) / rows.length;
  return { trades: rows.length, mine: avg("mine"), hold: avg("hold"), beat: rows.filter((r) => r.mine > r.hold).length };
}
