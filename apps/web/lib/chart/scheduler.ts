// Smart refresh: decides when each chart pane redraws its live data. Pure (time and frames are
// passed in), so it can be tested without a browser; lib/chart/refresh.ts runs it in the page.
//
// - Live ticks that arrive between two frames are merged: only the newest state is drawn.
// - The pane you're working in (focus) redraws every frame.
// - Other panes on screen redraw every frame while the chart work is cheap, and slow down to
//   4 or 1 redraws a second when a frame of chart work gets expensive (a slow device, 4 panes,
//   many indicators). The cost is measured, not guessed.
// - Panes off screen, or in a hidden tab, don't redraw at all; they catch up in one go on return.

export type Tier = "focus" | "visible" | "asleep";

export function tierOf(o: { active: boolean; onScreen: boolean; pageHidden: boolean }): Tier {
  if (o.pageHidden || !o.onScreen) return "asleep";
  return o.active ? "focus" : "visible";
}

/** Chart work per frame (ms, smoothed) above which other panes slow down. */
export const BUDGET = { light: 4, heavy: 8 } as const;

/** Milliseconds between redraws for a pane in this tier, given the recent cost of a frame of chart work. */
export function intervalFor(tier: Tier, loadMs: number): number {
  if (tier === "asleep") return Infinity;
  if (tier === "focus") return 0;
  if (loadMs < BUDGET.light) return 0;
  if (loadMs < BUDGET.heavy) return 250;
  return 1000;
}

export interface SchedulerEnv {
  now(): number;
  frame(cb: () => void): unknown;
  later(cb: () => void, ms: number): unknown;
  clearLater(id: unknown): void;
}

export interface RefreshStats {
  /** live updates that came in */
  requested: number;
  /** redraws done */
  drawn: number;
  /** updates merged into a later redraw instead of drawn on their own */
  merged: number;
  /** frames that had chart work */
  frames: number;
  /** average and worst ms of chart work in those frames */
  avgMs: number;
  maxMs: number;
  /** smoothed ms of chart work per frame, which sets the other panes' pace */
  loadMs: number;
  /** panes not redrawing now (off screen or hidden tab) */
  asleep: number;
  panes: number;
}

interface PaneState {
  active: boolean;
  onScreen: boolean;
  last: number;
}

export class FrameScheduler {
  /** Off: every update is drawn the moment it arrives, as before. */
  smart = true;
  load = 0;
  private panes = new Map<string, PaneState>();
  private pending = new Map<string, { pane: string; run: () => void }>();
  private pageHidden = false;
  private framed = false;
  private timer: unknown = null;
  private w = { requested: 0, drawn: 0, merged: 0, frames: 0, workMs: 0, maxMs: 0 };

  private env: SchedulerEnv;
  constructor(env: SchedulerEnv) {
    this.env = env;
  }

  setPane(pane: string, o: { active: boolean; onScreen: boolean }): void {
    const p = this.panes.get(pane);
    this.panes.set(pane, { active: o.active, onScreen: o.onScreen, last: p?.last ?? -Infinity });
    this.wake();
  }

  dropPane(pane: string): void {
    this.panes.delete(pane);
    for (const [k, j] of this.pending) if (j.pane === pane) this.pending.delete(k);
  }

  setPageHidden(hidden: boolean): void {
    this.pageHidden = hidden;
    if (!hidden) this.wake();
  }

  tier(pane: string): Tier {
    const p = this.panes.get(pane);
    return tierOf({ active: p?.active ?? true, onScreen: p?.onScreen ?? true, pageHidden: this.pageHidden });
  }

  /** Ask for `run` to be called when `pane` may redraw. A newer request for the same job replaces the older one. */
  request(pane: string, job: string, run: () => void): void {
    this.w.requested++;
    if (!this.smart) {
      this.measure(() => (this.safely(run), 1));
      return;
    }
    const key = `${pane}\u0000${job}`;
    if (this.pending.has(key)) this.w.merged++;
    this.pending.set(key, { pane, run });
    this.wake();
  }

  /** Counters since the last call, then reset. */
  takeStats(): RefreshStats {
    const w = this.w;
    let asleep = 0;
    for (const id of this.panes.keys()) if (this.tier(id) === "asleep") asleep++;
    const out: RefreshStats = {
      requested: w.requested,
      drawn: w.drawn,
      merged: w.merged,
      frames: w.frames,
      avgMs: w.frames ? w.workMs / w.frames : 0,
      maxMs: w.maxMs,
      loadMs: this.load,
      asleep,
      panes: this.panes.size,
    };
    this.w = { requested: 0, drawn: 0, merged: 0, frames: 0, workMs: 0, maxMs: 0 };
    return out;
  }

  private wake(): void {
    if (this.framed || this.pending.size === 0) return;
    this.framed = true;
    this.env.frame(() => this.flush());
  }

  private safely(run: () => void): void {
    try {
      run();
    } catch (e) {
      console.error("chart redraw failed", e);
    }
  }

  /** Times `work`, which returns how many jobs it ran; frames that ran none aren't counted. */
  private measure(work: () => number): void {
    const t0 = this.env.now();
    const ran = work();
    if (ran === 0) return;
    const dt = this.env.now() - t0;
    this.load = this.load * 0.8 + dt * 0.2;
    this.w.frames++;
    this.w.workMs += dt;
    this.w.maxMs = Math.max(this.w.maxMs, dt);
  }

  /** Runs every job whose pane may redraw now; keeps the rest for later. */
  flush(): void {
    this.framed = false;
    if (this.timer !== null) {
      this.env.clearLater(this.timer);
      this.timer = null;
    }
    const now = this.env.now();
    let soonest = Infinity;
    const ranPanes = new Set<string>();
    this.measure(() => {
      let ran = 0;
      for (const [key, job] of this.pending) {
        const p = this.panes.get(job.pane);
        const due = (p?.last ?? -Infinity) + intervalFor(this.tier(job.pane), this.load);
        if (due === Infinity) continue;
        if (now >= due || ranPanes.has(job.pane)) {
          this.pending.delete(key);
          this.safely(job.run);
          ranPanes.add(job.pane);
          this.w.drawn++;
          ran++;
        } else {
          soonest = Math.min(soonest, due);
        }
      }
      return ran;
    });
    for (const id of ranPanes) {
      const p = this.panes.get(id);
      if (p) p.last = now;
    }
    if (soonest < Infinity) this.timer = this.env.later(() => ((this.timer = null), this.wake()), Math.max(0, soonest - now));
  }
}
