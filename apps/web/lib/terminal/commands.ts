// The chat input's grammar: slash commands and @/$ mentions. Pure: the browser runs the result.
// Some commands act on the terminal directly (no model call): /chart, /tf, /layout, /pulse, /clear,
// /snap, /help. The rest expand into a plain-language prompt for the agent, so what's sent is
// readable in the log and the agent's tools do the work (it still never trades: orders are cards).
import { TIMEFRAMES, type Timeframe } from "../chart/types.ts";
import { LAYOUTS, parseMint, parseSymbol, type Layout, type TerminalAction } from "./model.ts";

export interface SlashCommand {
  name: string;
  usage: string;
  hint: string;
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { name: "analyze", usage: "/analyze [SYMBOL]", hint: "Technical read of the active chart (or SYMBOL), drawn on it" },
  { name: "brief", usage: "/brief", hint: "What's moving in the feed and the Pulse" },
  { name: "chart", usage: "/chart SYMBOL", hint: "Show a token on the active pane" },
  { name: "tf", usage: "/tf 15m", hint: `Timeframe of the active pane (${TIMEFRAMES.join(" ")})` },
  { name: "layout", usage: "/layout 4 [SOL JUP …]", hint: "Chart grid: 1, 2h, 2v or 4, optionally with tokens" },
  { name: "buy", usage: "/buy $20 SOL", hint: "Order card to buy (you confirm and sign)" },
  { name: "sell", usage: "/sell 50% JUP", hint: "Order card to sell (you confirm and sign)" },
  { name: "watch", usage: "/watch SOL < 180", hint: "Alert when price crosses a level" },
  { name: "plan", usage: "/plan buy $20 if SOL breaks my trendline", hint: "Arm Pulse with a trigger and an order" },
  { name: "yield", usage: "/yield [SPYx] [$1000]", hint: "Yield layer: rates, or the overlay ladder for a stock" },
  { name: "review", usage: "/review", hint: "How my trades are doing vs their thesis" },
  { name: "exit", usage: "/exit [50] [BONK …]", hint: "Move a share of positions to USDC: review, then one signature" },
  { name: "rebalance", usage: "/rebalance [defensive|balanced|aggressive]", hint: "Plan trades back to your target mix" },
  { name: "learn", usage: "/learn [topic]", hint: "The coach: your 20% process, drills and lessons; or ask to be taught a topic" },
  { name: "snap", usage: "/snap", hint: "Attach a picture of the active chart" },
  { name: "pulse", usage: "/pulse on|off", hint: "Turn the Pulse live watch on or off" },
  { name: "clear", usage: "/clear", hint: "Clear the conversation" },
  { name: "help", usage: "/help", hint: "List commands" },
];

export type CommandResult =
  | { kind: "prompt"; text: string }
  | { kind: "actions"; actions: TerminalAction[]; note: string }
  | { kind: "local"; op: "clear" | "help" | "snap"; text?: string }
  | { kind: "pulse"; on: boolean }
  | { kind: "error"; text: string };

/** Slash commands matching what's typed so far ("/an" -> analyze), while the name is still being typed. */
export function completeSlash(text: string): SlashCommand[] {
  const m = /^\/([a-z]*)$/i.exec(text);
  if (!m) return [];
  const q = m[1]!.toLowerCase();
  return SLASH_COMMANDS.filter((c) => c.name.startsWith(q));
}

const money = (s: string) => /^\$?\d+(\.\d+)?k?$/i.test(s);
const toUsd = (s: string) => {
  const n = parseFloat(s.replace("$", ""));
  return /k$/i.test(s) ? n * 1000 : n;
};

/** Runs `/name args`; returns null for text that isn't a command (sent as typed). */
export function runCommand(text: string, ctx: { activePane: number; activeSymbol?: string }): CommandResult | null {
  const m = /^\/([a-z]+)\b\s*([\s\S]*)$/i.exec(text.trim());
  if (!m) return null;
  const name = m[1]!.toLowerCase();
  const arg = m[2]!.trim();
  const words = arg.split(/\s+/).filter(Boolean);
  const here = ctx.activeSymbol ? `${ctx.activeSymbol} (the active chart)` : "this chart";

  switch (name) {
    case "analyze":
      return { kind: "prompt", text: `Do technical analysis on ${words[0] ? words[0].toUpperCase() : here} and draw it.${words.length > 1 ? ` ${words.slice(1).join(" ")}` : ""}` };
    case "brief":
      return { kind: "prompt", text: `Brief me: what's moving in the feed, and is there anything in the Pulse I should act on?${arg ? ` Focus: ${arg}` : ""}` };
    case "review":
      return { kind: "prompt", text: "Review my trades." };
    case "chart": {
      const mint = parseMint(words[0]);
      const symbol = mint ? undefined : parseSymbol(words[0]);
      if (!mint && !symbol) return { kind: "error", text: "Usage: /chart SOL (a symbol or a mint)" };
      return {
        kind: "actions",
        actions: [{ type: "pane", pane: ctx.activePane, ...(mint ? { symbol: mint.slice(0, 6), mint, source: "onchain" as const } : { symbol }) }],
        note: `Showing ${symbol ?? mint} on pane ${ctx.activePane + 1}`,
      };
    }
    case "tf": {
      const tf = TIMEFRAMES.find((t) => t === words[0]?.toLowerCase()) as Timeframe | undefined;
      if (!tf) return { kind: "error", text: `Usage: /tf ${TIMEFRAMES.join("|")}` };
      return { kind: "actions", actions: [{ type: "pane", pane: ctx.activePane, timeframe: tf }], note: `Pane ${ctx.activePane + 1} on ${tf}` };
    }
    case "layout": {
      const layout = LAYOUTS.find((l) => l === words[0]?.toLowerCase()) as Layout | undefined;
      if (!layout) return { kind: "error", text: "Usage: /layout 1|2h|2v|4 [SOL JUP …]" };
      const symbols = words.slice(1).map(parseSymbol).filter((s): s is string => !!s);
      const max = layout === "4" ? 4 : layout === "1" ? 1 : 2;
      return {
        kind: "actions",
        actions: [{ type: "layout", layout, ...(symbols.length && { panes: symbols.slice(0, max).map((symbol, pane) => ({ pane, symbol })) }) }],
        note: `Layout ${layout}${symbols.length ? `: ${symbols.slice(0, max).join(", ")}` : ""}`,
      };
    }
    case "buy":
    case "sell": {
      if (!words.length) return { kind: "error", text: `Usage: /${name} $20 SOL` };
      const amount = words.find((w) => money(w) || /^\d+(\.\d+)?%$/.test(w));
      const rest = words.filter((w) => w !== amount);
      const token = rest[0] ?? ctx.activeSymbol;
      if (!token) return { kind: "error", text: `Which token? /${name} $20 SOL` };
      const size = !amount ? "" : amount.endsWith("%") ? `${amount} of my` : amount.startsWith("$") || /k$/i.test(amount) ? `$${toUsd(amount)} of` : amount;
      return { kind: "prompt", text: `${name === "buy" ? "Buy" : "Sell"} ${size} ${token}${rest.length > 1 ? ` ${rest.slice(1).join(" ")}` : ""}`.replace(/\s+/g, " ").trim() };
    }
    case "watch": {
      const w = /^(\S+)\s*(<|>|below|above)\s*\$?([\d.]+)(.*)$/i.exec(arg);
      if (!w) return arg ? { kind: "prompt", text: `Set a watch: ${arg}` } : { kind: "error", text: "Usage: /watch SOL < 180" };
      const dir = w[2] === "<" || w[2]!.toLowerCase() === "below" ? "drops below" : "goes above";
      return { kind: "prompt", text: `Tell me if ${w[1]!.toUpperCase()} ${dir} $${w[3]}${w[4]!.trim() ? `, ${w[4]!.trim()}` : ""}` };
    }
    case "plan":
      return arg ? { kind: "prompt", text: `Arm a Pulse plan: ${arg}` } : { kind: "error", text: "Usage: /plan buy $20 if SOL breaks my trendline" };
    case "yield": {
      const amount = words.find(money);
      const sym = words.find((w) => w !== amount);
      if (!sym)
        return {
          kind: "prompt",
          text: "What can tokenized stocks earn right now? Show the live yield rates, and be straight about which overlays are worth it.",
        };
      return {
        kind: "prompt",
        text: `What could ${sym} earn as a yield overlay on ${amount ? `$${toUsd(amount)}` : "$1000"}? Walk the ladder and show me the overlay card.`,
      };
    }
    case "exit": {
      const isPct = (w: string) => /^\d{1,3}%?$/.test(w);
      const pct = words.find(isPct);
      const share = pct ? Math.min(100, Math.max(1, parseInt(pct, 10))) : undefined;
      const symbols = words.filter((w) => !isPct(w)).map(parseSymbol).filter((s): s is string => !!s);
      return {
        kind: "actions",
        actions: [{ type: "portfolio", plan: "exit", ...(share && { sharePct: share }), ...(symbols.length && { symbols }) }],
        note: `Exit plan${symbols.length ? ` for ${symbols.join(", ")}` : ""}${share ? ` (${share}%)` : ""} is in Portfolio to review.`,
      };
    }
    case "rebalance": {
      const preset = (["defensive", "balanced", "aggressive"] as const).find((p) => p === words[0]?.toLowerCase());
      if (words[0] && !preset) return { kind: "error", text: "Usage: /rebalance [defensive|balanced|aggressive]" };
      return { kind: "actions", actions: [{ type: "portfolio", plan: "rebalance", ...(preset && { preset }) }], note: "Rebalance plan is in Portfolio to review." };
    }
    case "learn":
      return arg
        ? { kind: "prompt", text: `Teach me ${arg}. Explain it step by step using what's on my screen, then give me one thing to try myself in the app.` }
        : { kind: "actions", actions: [{ type: "view", open: { activity: true }, activityTab: "coach" }], note: "The coach is open: your five calls, a drill and lessons." };
    case "snap":
      return { kind: "local", op: "snap" };
    case "pulse": {
      const on = words[0]?.toLowerCase();
      if (on !== "on" && on !== "off") return { kind: "error", text: "Usage: /pulse on|off" };
      return { kind: "pulse", on: on === "on" };
    }
    case "clear":
      return { kind: "local", op: "clear" };
    case "help":
      return { kind: "local", op: "help", text: SLASH_COMMANDS.map((c) => `${c.usage}  ${c.hint}`).join("\n") };
    default:
      return { kind: "error", text: `Unknown command /${name}. Type / to see the list.` };
  }
}

/* ------------------------------------------------------------ mentions */

export interface Mention {
  /** what the menu shows */
  label: string;
  /** what goes into the text */
  insert: string;
  hint?: string;
  group: "token" | "pane" | "drawing";
}

/** The @ or $ word ending at the caret, if any: "buy $jU|" -> { trigger: "$", query: "jU", start: 4 }. */
export function mentionAt(text: string, caret: number): { trigger: "@" | "$"; query: string; start: number } | null {
  const m = /(^|\s)([@$])([\w.:-]*)$/.exec(text.slice(0, caret));
  if (!m) return null;
  // "$20" is money, not a token
  if (m[2] === "$" && /^\d/.test(m[3]!)) return null;
  return { trigger: m[2] as "@" | "$", query: m[3]!, start: caret - m[3]!.length - 1 };
}

/** Candidates for a mention: `$` only tokens; `@` panes, drawings and tokens. Prefix matches first. */
export function filterMentions(trigger: "@" | "$", query: string, all: Mention[], max = 8): Mention[] {
  const q = query.toLowerCase();
  const pool = trigger === "$" ? all.filter((m) => m.group === "token") : all;
  const seen = new Set<string>();
  const score = (m: Mention) => {
    const l = m.label.toLowerCase();
    return l.startsWith(q) ? 0 : l.includes(q) || (m.hint ?? "").toLowerCase().includes(q) ? 1 : 2;
  };
  return pool
    .filter((m) => score(m) < 2 && !seen.has(m.label) && seen.add(m.label))
    .sort((a, b) => score(a) - score(b))
    .slice(0, max);
}

/** Replaces the mention being typed with the chosen one; returns the new text and caret. */
export function applyMention(text: string, at: { start: number; query: string }, m: Mention): { text: string; caret: number } {
  const end = at.start + 1 + at.query.length;
  const insert = `${m.insert} `;
  return { text: text.slice(0, at.start) + insert + text.slice(end), caret: at.start + insert.length };
}
