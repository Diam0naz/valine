import "server-only";
// The chat's Lab tools (added 31 Dec, Josh's ask): run a backtest the way the Lab screen does, and read
// the strategy log the browser keeps. The server runs the test; the browser counts the variant for the
// luck check and writes the log entry, because both live on the user's device.

import type { ChatTool, ToolContext } from "../tools";
import type { Metrics } from "./engine";
import { ideaKey, judge, logSummary, type Evidence } from "./log";
import { historyCheck, luckCheck, variantKey, type ReturnStats } from "./luck";
import { CONDITIONS, PRESETS, customChanges, describeCustom, parseCustom, presetById, presetParams, sweepValues, type CustomSpec, type RuleSpec } from "./rules";
import { runLab } from "./run";

const pct = (x: number | null | undefined, d = 1) => (x === null || x === undefined ? null : Number((x * 100).toFixed(d)));
const num = (x: number | null | undefined, d = 2) => (x === null || x === undefined ? null : Number(x.toFixed(d)));

/** The numbers the model needs, in plain units: percentages as percent, money in dollars. */
function brief(m: Metrics) {
  return {
    returnPerYearPct: pct(m.cagr),
    maxDrawdownPct: pct(m.maxDrawdown),
    calmar: num(m.calmar),
    tenThousandBecame: Math.round(m.endValue),
    trades: m.trades,
    roundTrips: m.roundTrips,
    winRatePct: pct(m.winRate, 0),
    profitPerRoundTripPct: pct(m.avgTrade, 2),
    averageWinPct: pct(m.avgWin, 2),
    averageLossPct: pct(m.avgLoss, 2),
    winsPayForLosses: num(m.payoff, 1),
    breakEvenWinRatePct: pct(m.breakEvenWinRate, 0),
    daysInMarketPct: pct(m.exposure, 0),
    costsPaid: Math.round(m.costsPaid),
  };
}

/* ------------------------------------------------- the user's own rules */

/** One building block, as both chat models accept it: a type and the plain numbers it uses. */
const COND_SCHEMA = {
  type: "object",
  properties: {
    type: { type: "string", enum: CONDITIONS.map((c) => c.type) },
    n: { type: "number" },
    ma: { type: "string", enum: ["sma", "ema"] },
    fast: { type: "number" },
    slow: { type: "number" },
    level: { type: "number" },
    pct: { type: "number" },
    k: { type: "number" },
  },
  required: ["type"],
  additionalProperties: false,
};

/** A whole custom rule: what the Lab's builder makes. */
export const CUSTOM_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string", description: "Short name, in the user's words where they gave one." },
    entry: { type: "array", items: COND_SCHEMA, description: "Every one must hold to buy (up to 6)." },
    exit: { type: "array", items: COND_SCHEMA, description: "Any one sells (up to 6)." },
    stopPct: { type: "number", description: "Sell if the close falls this % below the entry (0.5-90)." },
    takePct: { type: "number", description: "Sell if the close rises this % above the entry (0.5-1000)." },
    maxDays: { type: "number", description: "Sell after this many days held (1-365)." },
    sizePct: { type: "number", description: "Share of the strategy's budget while in, 1-100 (default 100)." },
  },
  required: ["name", "entry"],
  additionalProperties: false,
};

const BLOCKS = CONDITIONS.map((c) => `${c.type} (${c.label}; ${c.params.map((p) => `${p.key} ${p.min}-${p.max}`).join(", ")}${c.extra?.ma ? ", ma sma or ema" : ""})`).join("; ");

export const saveLabRuleTool: ChatTool = {
  name: "save_lab_rule",
  description:
    "Save the user's own trading rule to their Lab, built from what they describe in words or show in a picture (a strategy " +
    "screenshot, notes, a checklist). The rule is data made of blocks, never code. It is spot and long-only and reads closed daily " +
    "bars. Blocks: " +
    BLOCKS +
    ". Entry conditions must all hold to buy; any exit condition sells; a stop, a target and a maximum hold are extra ways out. " +
    "Saving puts the rule in the Lab's 'My rules' list, where the user can test it or run it live (live only prepares cards they " +
    "confirm). Saving never trades. Returns the rule as saved, in plain words, and anything that had to change.",
  parameters: CUSTOM_SCHEMA as ChatTool["parameters"],
  run: async (args, ctx) => {
    const parsed = parseCustom(args);
    if ("error" in parsed) return { error: parsed.error };
    const changes = customChanges(args, parsed);
    ctx.labRules.push(parsed);
    return {
      saved: parsed.name,
      rule: describeCustom(parsed),
      changes,
      where: "The Lab tab, under My rules. It can be tested there or with run_backtest (pass it as custom).",
    };
  },
};

const beats = (a: Metrics, b: Metrics) => a.cagr > 0 && (a.calmar ?? Infinity) > (b.calmar ?? (b.cagr > 0 ? Infinity : -Infinity));
const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
const RULES = PRESETS.filter((p) => p.id !== "hold");

export const runBacktestTool: ChatTool = {
  name: "run_backtest",
  description:
    "Run a Lab backtest of one of Valine's rules on a token's daily history, after fees and spread, against simply holding. " +
    "mode 'walkforward' (best for judging a rule): tune on a stretch, test on the next stretch it never saw, roll forward to today. " +
    "mode 'single': fit on older years, judge on the newer unseen years. mode 'compare': every rule at its defaults on the same unseen years. " +
    "Returns the results, the luck check, the history check and the strategy log's verdict (survived, unproven or died), and shows the " +
    "result curve in the chat. The test is recorded in the user's strategy log. Rules: " +
    RULES.map((p) => `${p.id} (${p.name}; settings ${p.params.map((s) => `${s.key} ${s.min}-${s.max}, default ${s.default}`).join(", ") || "none"})`).join("; ") +
    ". Spot and long-only. A backtest is not a promise.",
  parameters: {
    type: "object",
    properties: {
      token: { type: "string", description: "Symbol (SOL, BTC, JUP…) or a mint." },
      mode: { type: "string", enum: ["walkforward", "single", "compare"] },
      rule: { type: "string", enum: RULES.map((p) => p.id), description: "A built-in rule. Not needed for compare, or when custom is given." },
      custom: { ...CUSTOM_SCHEMA, description: "The user's own rule (the same shape save_lab_rule takes), in place of rule." },
      // Every setting any rule takes, as plain numbers: a fixed shape both chat models accept.
      params: {
        type: "object",
        description: "Settings for the rule, by key (see each rule's settings); missing ones use the defaults.",
        properties: Object.fromEntries([...new Set(RULES.flatMap((p) => p.params.map((x) => x.key)))].map((k) => [k, { type: "number" }])),
      },
      costMultiplier: { type: "number", description: "1 (default, 15 bps a side), 2 or 4 to test with heavier costs." },
      safetySwitch: { type: "boolean", description: "Stay out while the rule's last 8 paper trades add up to a loss." },
    },
    required: ["token", "mode"],
    additionalProperties: false,
  },
  run: async (args, ctx) => {
    const token = typeof args.token === "string" ? args.token.trim().slice(0, 64) : "";
    const mode = args.mode === "single" || args.mode === "compare" ? args.mode : "walkforward";
    const preset = typeof args.rule === "string" ? presetById(args.rule) : undefined;
    if (!token) return { error: "Pass a token." };
    let custom: CustomSpec | undefined;
    if (!preset && args.custom && typeof args.custom === "object") {
      const c = parseCustom(args.custom);
      if ("error" in c) return { error: c.error };
      custom = c;
    }
    if (mode !== "compare" && !custom && (!preset || preset.id === "hold")) return { error: `Pick a rule: ${RULES.map((p) => p.id).join(", ")}, or pass custom.` };
    const mult = typeof args.costMultiplier === "number" && args.costMultiplier >= 1 && args.costMultiplier <= 4 ? args.costMultiplier : 1;
    const safetySwitch = args.safetySwitch === true;
    const spec: RuleSpec | undefined = custom
      ? { kind: "custom", custom }
      : preset
        ? { kind: "preset", id: preset.id, params: presetParams(preset, (args.params ?? {}) as Record<string, unknown>) }
        : undefined;

    const r = await runLab({ token, mode, spec, costMultiplier: mult, safetySwitch });
    if (r.status !== 200) return { error: String(r.json.error ?? "Backtest failed") };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the Lab's own JSON, typed where it is built
    const j = r.json as any;
    const keyOf = (s: RuleSpec) => variantKey({ spec: s, token: j.token, costMultiplier: mult, safetySwitch, split: j.split });
    const base = {
      token: j.token,
      history: `${j.history.days} days from ${j.source === "binance" ? "Binance" : "on-chain pools"} (${day(j.history.from)} to ${day(j.history.to)})`,
      costsBpsPerSide: j.costs.feeBps + j.costs.spreadBps,
      warnings: j.warnings as string[],
    };

    if (mode === "compare") {
      const keys = (j.rows as { spec: RuleSpec }[]).map((x) => keyOf(x.spec));
      ctx.labRuns.push({ trialKeys: keys });
      ctx.lab.trials += keys.length;
      return {
        ...base,
        unseenFrom: day(j.split),
        ranking: "by unseen Calmar (return per unit of worst drawdown)",
        rows: (j.rows as { name: string; group: string; unseen: Metrics; lookahead: boolean }[]).slice(0, 10).map((x) => ({
          rule: x.name,
          group: x.group,
          returnPerYearPct: pct(x.unseen.cagr),
          maxDrawdownPct: pct(x.unseen.maxDrawdown),
          calmar: num(x.unseen.calmar),
          trades: x.unseen.trades,
          profitPerRoundTripPct: pct(x.unseen.avgTrade, 2),
          lookaheadOk: x.lookahead,
        })),
        hold: { returnPerYearPct: pct(j.hold.unseen.cagr), maxDrawdownPct: pct(j.hold.unseen.maxDrawdown), calmar: num(j.hold.unseen.calmar) },
        variantsTriedOnDevice: ctx.lab.trials,
      };
    }

    const walk = mode === "walkforward";
    const metrics: Metrics = walk ? j.metrics : j.unseen.metrics;
    const hold: Metrics = walk ? j.hold.metrics : j.hold.unseen.metrics;
    const stats: ReturnStats | null = walk ? j.stats : (j.unseenStats ?? null);
    const years: number = walk ? j.testYears : (j.history.to - j.split) / 86_400 / 365;
    // Walk-forward tunes over the sweep's settings: each one tried counts toward the luck check.
    const tried: RuleSpec[] =
      walk && j.tuned && preset?.sweep && spec?.kind === "preset"
        ? sweepValues(preset, spec.params!).map((v) => ({ ...spec, params: { ...spec.params, [preset.sweep!]: v } }))
        : [j.spec];
    ctx.lab.trials += tried.length;
    const luck = stats ? luckCheck(stats, Math.max(1, ctx.lab.trials)) : null;
    const hist = luck ? historyCheck(luck.sharpeYear, years) : null;
    const evidence: Evidence = {
      test: walk ? "walkforward" : "single",
      cagr: metrics.cagr,
      beatsHold: beats(metrics, hold),
      trades: metrics.trades,
      lookaheadOk: j.lookahead.ok,
      luckPass: luck ? luck.pass : null,
      trials: Math.max(1, ctx.lab.trials),
      history: hist,
      ...(walk && { windows: { n: j.windows.length, beatHold: j.beatHold } }),
    };
    const fate = judge(evidence);
    ctx.labRuns.push({
      trialKeys: tried.map(keyOf),
      log: { key: ideaKey(j.spec, j.token), at: Date.now(), token: j.token, name: j.rule.name, test: evidence.test, ...fate },
    });
    const ruleCurve = (walk ? j.equity : j.unseen.equity) as { time: number; value: number }[];
    const holdCurve = (walk ? j.hold.equity : j.hold.unseen.equity) as { time: number; value: number }[];
    if (ctx.pictures.length < 3 && ruleCurve.length > 1) {
      ctx.pictures.push({
        kind: "curve",
        title: `${j.rule.name} · ${j.token}${walk ? " · walk-forward" : " · unseen years"}`,
        caption: walk ? `${j.windows.length} test windows it never saw, chained, vs holding the same days` : `Unseen years from ${day(j.split)} vs holding`,
        rule: ruleCurve,
        hold: holdCurve,
      });
    }
    return {
      ...base,
      rule: j.rule.name,
      about: j.rule.about,
      ...(walk
        ? {
            method: `tune on ${Math.round(j.sizes.trainDays / 30.4)} months, test on the next ${Math.round(j.sizes.testDays / 30.4)}, roll forward`,
            windows: j.windows.length,
            windowsBeatHold: j.beatHold,
            windowsMadeMoney: j.madeMoney,
            settingsPicked: j.settingsChosen,
            verdict: j.verdict,
          }
        : { unseenFrom: day(j.split), fittedYears: { returnPerYearPct: pct(j.fitted.metrics.cagr), maxDrawdownPct: pct(j.fitted.metrics.maxDrawdown) } }),
      tested: brief(metrics),
      hold: brief(hold),
      lookaheadOk: j.lookahead.ok,
      luckCheck: luck ? { pass: luck.pass, sharpePerYear: num(luck.sharpeYear), barPerYear: num(luck.barYear), text: luck.text } : "not enough days to judge",
      historyCheck: hist ? hist.text : "not enough days to judge",
      strategyLog: { fate: fate.fate, reason: fate.reason },
      shown: "The result curve is shown in the chat under your reply.",
    };
  },
};

export const readStrategyLogTool: ChatTool = {
  name: "read_strategy_log",
  description:
    "Read the user's strategy log: every rule they tested in the Lab on this device (or you tested for them), marked survived, unproven " +
    "or died with the reason and their own notes, newest first, plus how many variants they've tried. Read it before suggesting what to " +
    "test next, so you don't suggest an idea that already died.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  run: async (_args, ctx: ToolContext) => ({
    variantsTriedOnDevice: ctx.lab.trials,
    summary: logSummary(ctx.lab.log.map((e, i) => ({ ...e, key: String(i) }))),
    entries: ctx.lab.log.map((e) => ({ ...e, at: new Date(e.at).toISOString().slice(0, 10) })),
  }),
};
