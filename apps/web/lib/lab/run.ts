import "server-only";
import { dailyHistory } from "./data";
import { BUY_AND_HOLD, DEFAULT_COSTS, lookaheadCheck, run, type Bar, type Metrics, type Rule, type RunResult } from "./engine";
import { returnStats } from "./luck";
import { pickSizes, walkForward, walkVerdict, windowPlan } from "./walkforward";
import { PRESETS, buildRule, describeCustom, presetById, presetParams, sweepValues, type RuleSpec } from "./rules";

const DAY = 86_400;
/** Shortest fitting or unseen window worth reporting: annualising a few days produces nonsense. */
const MIN_WINDOW_DAYS = 60;

function slim(r: RunResult) {
  // At most 160 points of the equity curve for the chart.
  const step = Math.max(1, Math.ceil(r.equity.length / 160));
  return { metrics: r.metrics, equity: r.equity.filter((_, i) => i % step === 0 || i === r.equity.length - 1), switchedOffDays: r.switchedOffDays };
}

interface Setup {
  bars: Bar[];
  split: number;
  first: number;
  costs: { feeBps: number; spreadBps: number };
  safetySwitch?: { lookback: number };
}

function both(rule: Rule, s: Setup) {
  // Each rule's own warm-up decides when it can first trade; the split is the same for all.
  const from = Math.max(s.first, s.bars[Math.min(s.bars.length - 1, rule.warmup - 1)]!.time);
  const fitted = run(s.bars, rule, { costs: s.costs, safetySwitch: s.safetySwitch, from, to: s.split - 1 });
  const unseen = run(s.bars, rule, { costs: s.costs, safetySwitch: s.safetySwitch, from: s.split });
  return { fitted, unseen };
}

const row = (m: Metrics) => ({ cagr: m.cagr, maxDrawdown: m.maxDrawdown, calmar: m.calmar, trades: m.trades, winRate: m.winRate, exposure: m.exposure, endValue: m.endValue, avgTrade: m.avgTrade, payoff: m.payoff });

/** What runLab answers: the JSON the Lab API sends, and its HTTP status. */
export interface LabAnswer {
  status: number;
  json: Record<string, unknown>;
}

/**
 * runLab({ spec, token, split?, costMultiplier?, safetySwitch?, mode? }): the Lab, shared by /api/lab and the
 * chat's run_backtest tool, so both test the same way.
 * - mode "single" (default): the rule on the token's daily history, fitted vs unseen years (a fresh
 *   $10,000 each), buy-and-hold on both, the look-ahead check, and warnings when history is short.
 * - mode "compare": every preset with its default settings (plus `extra` custom rules), ranked by
 *   Calmar on the unseen years, contest style, with a note on how many rules were tried.
 * - mode "sweep": one preset across a range of its main setting, to see whether it only works at one value.
 * - mode "walkforward": tune on a stretch, test on the next stretch it never saw, roll forward to the
 *   end (2 years / 6 months when the history allows); only the test stretches count. A preset is
 *   tuned over its sweep values; a custom rule is tested as it is.
 * `rule` (a preset id) is still accepted in place of `spec`.
 */
export async function runLab(body: Record<string, unknown> | null): Promise<LabAnswer> {
  const mode = body?.mode === "compare" || body?.mode === "sweep" || body?.mode === "walkforward" ? body.mode : "single";
  const token = typeof body?.token === "string" ? body.token.trim().slice(0, 64) : "";
  if (!token) return ({ status: 400, json: { error: "Pass a token." } });
  const specIn = body?.spec ?? (typeof body?.rule === "string" ? { kind: "preset", id: body.rule } : undefined);
  const built = mode === "compare" ? null : buildRule(specIn);
  if (built && "error" in built) return ({ status: 400, json: { error: built.error } });

  const mult = typeof body?.costMultiplier === "number" && body.costMultiplier >= 0 && body.costMultiplier <= 10 ? body.costMultiplier : 1;
  const costs = { feeBps: DEFAULT_COSTS.feeBps * mult, spreadBps: DEFAULT_COSTS.spreadBps * mult };
  const safetySwitch = body?.safetySwitch === true ? { lookback: 8 } : undefined;

  try {
    const h = await dailyHistory(token);
    const bars = h.bars;
    // The warm-up the test needs: one rule's own, or (comparing) the library's longest default.
    const warm = built ? built.rule.warmup : Math.max(...PRESETS.map((p) => p.build(presetParams(p)).warmup));
    const from = h.source === "binance" ? "Binance" : "on-chain pools";
    if (bars.length < warm + 2 * MIN_WINDOW_DAYS) {
      return ({ status: 422, json: {
          error: `Only ${bars.length} days of ${h.symbol} history from ${from}: ${built ? "this rule" : "the library's slowest rule"} needs ${warm} days to warm up, then at least ${MIN_WINDOW_DAYS} days each to fit and to test.${h.source === "onchain" ? " Binance has years of history but couldn't be reached from this server." : ""}`,
        } });
    }
    // One split per token for every view: after the library's longest default warm-up (or this
    // rule's, if longer) whenever the history allows, so a leaderboard row opened on its own shows
    // the same unseen years.
    const libWarm = Math.max(...PRESETS.map((p) => p.build(presetParams(p)).warmup));
    const splitWarm = bars.length >= Math.max(warm, libWarm) + 2 * MIN_WINDOW_DAYS ? Math.max(warm, libWarm) : warm;
    const first = bars[splitWarm - 1]!.time;
    const last = bars[bars.length - 1]!.time;
    const asked = typeof body?.split === "number" ? body.split : null;
    const split = asked && asked - first >= MIN_WINDOW_DAYS * DAY && last - asked >= MIN_WINDOW_DAYS * DAY ? asked : Math.floor(first + (last - first) * 0.6);
    if (last - split < MIN_WINDOW_DAYS * DAY || split - first < MIN_WINDOW_DAYS * DAY) {
      return ({ status: 422, json: { error: `Not enough history to split into a fitting window and an unseen window of ${MIN_WINDOW_DAYS} days each.` } });
    }
    const s: Setup = { bars, split, first: bars[0]!.time, costs, safetySwitch };
    const hold = both(BUY_AND_HOLD, s);
    const unseenDays = (last - split) / DAY;

    const warnings: string[] = [];
    if (h.source === "onchain") warnings.push(`On-chain history only (${bars.length} days, since the top pool opened). Binance, with years of history, couldn't be reached from this server.`);
    if (unseenDays < 365) warnings.push(`The unseen test covers only ${Math.round(unseenDays)} days: too short to trust. A year or more, through both rising and falling markets, is the minimum.`);
    const base = {
      token: h.symbol,
      mint: h.mint,
      source: h.source,
      history: { from: bars[0]!.time, to: last, days: bars.length },
      split,
      costs,
      safetySwitch: !!safetySwitch,
    };

    if (mode === "compare") {
      const extra = Array.isArray(body?.extra) ? (body!.extra as unknown[]).slice(0, 6) : [];
      const specs: RuleSpec[] = [
        ...PRESETS.filter((p) => p.id !== "hold").map((p) => ({ kind: "preset" as const, id: p.id, params: presetParams(p) })),
        ...extra.map((e) => ({ kind: "custom" as const, custom: (e as { custom?: unknown })?.custom })) as RuleSpec[],
      ];
      const rows = specs
        .map((spec) => {
          const b = buildRule(spec);
          if ("error" in b) return null;
          const r = both(b.rule, s);
          const preset = b.spec.kind === "preset" ? presetById(b.spec.id) : undefined;
          return {
            spec: b.spec,
            name: b.rule.name,
            group: preset?.group ?? "Custom",
            fitted: row(r.fitted.metrics),
            unseen: row(r.unseen.metrics),
            lookahead: lookaheadCheck(bars, b.rule).ok,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .sort((a, b) => (b.unseen.calmar ?? -Infinity) - (a.unseen.calmar ?? -Infinity));
      warnings.push(
        `${rows.length} rules were tested on the same unseen years. The more you try, the more likely the best of them got lucky: treat the winner as a candidate to test again on other tokens and later data, not a proven edge.`,
      );
      return ({ status: 200, json: { mode, ...base, rows, hold: { fitted: row(hold.fitted.metrics), unseen: row(hold.unseen.metrics) }, warnings } });
    }

    const { rule, spec } = built!;
    if (mode === "walkforward") {
      const preset = spec.kind === "preset" ? presetById(spec.id) : undefined;
      const params = spec.kind === "preset" ? (spec.params ?? (preset ? presetParams(preset) : {})) : {};
      const candidates = preset?.sweep ? sweepValues(preset, params).map((v) => preset.build({ ...params, [preset.sweep!]: v })) : [rule];
      // Tuning starts once the slowest candidate has warmed up, so every setting is judged on the same days.
      const wfWarm = Math.max(...candidates.map((c) => c.warmup));
      if (bars.length < wfWarm + 1) return ({ status: 422, json: { error: `Not enough history to warm this rule up (${wfWarm} days needed).` } });
      const wfFirst = bars[wfWarm - 1]!.time;
      const sizes = pickSizes(bars, wfFirst);
      if (!sizes) {
        return ({ status: 422, json: { error: `Only ${bars.length} days of ${h.symbol} history: walk-forward needs at least three rounds of tuning on 6 months and testing on the next 2, after a ${wfWarm}-day warm-up. Try the single test, or a token with more history.` } });
      }
      const wf = walkForward(bars, candidates, BUY_AND_HOLD, windowPlan(bars, wfFirst, sizes), sizes, { costs, safetySwitch });
      const testDays = wf.equity.length ? (wf.equity[wf.equity.length - 1]!.time - wf.equity[0]!.time) / DAY : 0;
      const wfWarnings = warnings.filter((w) => !w.startsWith("The unseen test covers"));
      if (wf.metrics.trades < 10) wfWarnings.push(`Only ${wf.metrics.trades} trades across all test windows: a few lucky trades can make any rule look good.`);
      const thin = (e: typeof wf.equity) => {
        const step = Math.max(1, Math.ceil(e.length / 160));
        return e.filter((_, i) => i % step === 0 || i === e.length - 1);
      };
      return ({ status: 200, json: {
        mode,
        ...base,
        rule: { id: rule.id, name: rule.name, about: spec.kind === "custom" ? describeCustom(spec.custom) : preset?.about },
        spec,
        tuned: candidates.length > 1 ? { label: preset!.params.find((p) => p.key === preset!.sweep)!.label, values: candidates.length } : null,
        sizes,
        windows: wf.windows.map((w) => ({ trainFrom: w.trainFrom, testFrom: w.testFrom, testTo: w.testTo, chosenName: w.chosenName, trainCalmar: w.trainCalmar, test: row(w.test), hold: row(w.hold), ret: w.test.endValue / w.test.startValue - 1, holdRet: w.hold.endValue / w.hold.startValue - 1 })),
        metrics: wf.metrics,
        equity: thin(wf.equity),
        hold: { metrics: wf.holdMetrics, equity: thin(wf.holdEquity) },
        madeMoney: wf.madeMoney,
        beatHold: wf.beatHold,
        settingsChosen: wf.settingsChosen,
        testYears: testDays / 365,
        stats: returnStats(wf.equity.map((p) => p.value)),
        lookahead: lookaheadCheck(bars, rule),
        verdict: walkVerdict(wf),
        warnings: wfWarnings,
      } });
    }
    if (mode === "sweep") {
      const preset = spec.kind === "preset" ? presetById(spec.id) : undefined;
      if (spec.kind !== "preset" || !preset?.sweep) return ({ status: 400, json: { error: "This rule has no setting to sweep." } });
      const key = preset.sweep;
      const param = preset.params.find((p) => p.key === key)!;
      const points = sweepValues(preset, spec.params!).map((v) => {
        const r = both(preset.build({ ...spec.params!, [key]: v }), s);
        return { value: v, fitted: row(r.fitted.metrics), unseen: row(r.unseen.metrics) };
      });
      // "Good" means it made money and beat holding by return per unit of drawdown; losing less than
      // holding is not an edge.
      const holdCalmar = hold.unseen.metrics.calmar ?? -Infinity;
      const good = points.filter((p) => p.unseen.cagr > 0 && (p.unseen.calmar ?? -Infinity) > holdCalmar).length;
      const lostLess = points.filter((p) => p.unseen.cagr <= 0 && p.unseen.cagr > hold.unseen.metrics.cagr).length;
      const n = points.length;
      const verdict =
        good === n
          ? `Made money and beat holding at every setting tried: a sign of a real effect rather than one lucky number.`
          : good >= Math.ceil(n / 2)
            ? `Made money and beat holding at ${good} of ${n} settings: fairly robust.`
            : good > 0
              ? `Made money and beat holding at only ${good} of ${n} settings: the result depends on the exact number, a sign of overfitting.`
              : lostLess === n
                ? `Lost money at every setting tried, though less than holding each time: it limited losses, it didn't find an edge.`
                : `Didn't make money at any setting tried.`;
      return ({ status: 200, json: { mode, ...base, rule: { name: rule.name }, param: { key, label: param.label, unit: param.unit ?? "", current: spec.params![key] }, points, hold: row(hold.unseen.metrics), verdict, warnings } });
    }

    const r = both(rule, s);
    if (r.unseen.metrics.trades < 10) warnings.push(`Only ${r.unseen.metrics.trades} trades in the unseen years: a few lucky trades can make any rule look good.`);
    return ({ status: 200, json: {
      mode,
      ...base,
      rule: { id: rule.id, name: rule.name, about: spec.kind === "custom" ? describeCustom(spec.custom) : presetById(spec.id)?.about },
      spec,
      fitted: slim(r.fitted),
      unseen: slim(r.unseen),
      // daily return stats of the whole unseen curve, for the luck check (the browser adds the try count)
      unseenStats: returnStats(r.unseen.equity.map((p) => p.value)),
      hold: { fitted: slim(hold.fitted).metrics, unseen: slim(hold.unseen) },
      lookahead: lookaheadCheck(bars, rule),
      warnings,
    } });
  } catch (e) {
    return ({ status: 502, json: { error: e instanceof Error ? e.message : "Backtest failed" } });
  }
}
