// A slimmer request for providers with small free limits (Groq counts every token of the prompt, the
// tool list and the reply room against a per-minute budget of a few thousand). The full request is
// about 8,500 tokens: the instructions are ~2,500 and the twenty tool definitions most of the rest.
// Here a message gets the tools its words point to, plus the core three, and only the parts of the
// instructions those tools need. No model call is spent on choosing: it's plain word matching.

/** Always offered: live data and order cards. */
export const CORE_TOOLS = ["get_token_info", "get_sol_price", "propose_order"] as const;

/** Tools a message's words point to, besides the core. Checked in order; the list is capped. */
const RULES: { tools: string[]; re: RegExp }[] = [
  { tools: ["analyze_chart", "update_chart"], re: /\b(analy[sz]|technical|\bta\b|chart|support|resistance|trend|levels?|draw|indicator|rsi|macd|ema|sma|vwap|bollinger|fib|pattern|setup|breakout|candle)/i },
  { tools: ["create_watch"], re: /\b(watch (for|if)|alert|tell me (if|when)|notify|let me know (if|when)|ping me)\b/i },
  { tools: ["review_trades"], re: /\b(review|my trades|how (are|is) my|journal|p&l|pnl|performance)\b/i },
  { tools: ["run_backtest", "read_strategy_log"], re: /\b(backtest|test (it|this|that|the|a|my)|would .* have|walk.?forward|strategy|rule works?|what should i test)\b/i },
  { tools: ["save_lab_rule", "run_backtest"], re: /\b(my rules?|a rule|this rule|set (up )?(a |my |the )?(rule|strategy)|save (it|this|the|my)|to (the|my) lab|in the lab|entry (rule|condition)|exit (rule|condition)|stop.?loss|take.?profit|my (strategy|system|setup)|set (this|it) up)\b/i },
  { tools: ["remember_note"], re: /\b(remember|note (that|this)|keep in mind|don'?t forget|from now on|i (always|never|usually|prefer)|my rule is|lesson)\b/i },
  { tools: ["arm_plan"], re: /\b(if it (breaks|crosses|hits|loses)|arm|trigger|when it (breaks|crosses|hits))\b/i },
  { tools: ["prepare_portfolio_plan"], re: /\b(portfolio|rebalance|get me out|save my funds|stables?|move to usdc|exit|crash|holdings)\b/i },
  { tools: ["get_feed"], re: /\b(feed|news|brief|what'?s moving|headlines?)\b/i },
  { tools: ["get_attention"], re: /\b(attention|hype|sentiment|ct\b|crypto twitter|talking about|fear|greed|mindshare)\b/i },
  { tools: ["get_yield", "plan_overlay"], re: /\b(yield|earn|apy|apr|lend|borrow|carry|xstock|stock tokens?|[a-z]{2,5}x\b)/i },
  { tools: ["set_layout"], re: /\b(layout|grid|side by side|monitor|[2-4].?charts?)\b/i },
  { tools: ["manage_watchlist"], re: /\bwatch ?list\b/i },
  { tools: ["show_panel"], re: /\b(open|show) (the )?(lab|coach|portfolio|journal|pulse|yield|watchers|feed|attention|panel|tab)\b/i },
  { tools: ["erase_drawings"], re: /\b(erase|clear|remove|delete) (my |the |all )?(drawings?|lines?)\b/i },
  { tools: ["show_chart"], re: /\b(picture|image|screenshot|show me|snapshot)\b/i },
];

/** At most this many tools in a slim request. */
export const MAX_LEAN_TOOLS = 8;

/** The tools for one message: the core three, then what its words point to, in order, capped. */
export function pickTools(text: string): string[] {
  const out: string[] = [...CORE_TOOLS];
  for (const r of RULES) {
    if (!r.re.test(text)) continue;
    for (const t of r.tools) if (!out.includes(t)) out.push(t);
  }
  return out.slice(0, MAX_LEAN_TOOLS);
}

/** Sections every slim prompt keeps, by the start of their heading line. */
const ALWAYS = ["Data:", "Orders:", "The terminal", "Memory"];

/**
 * The instructions cut to what these tools need: the opening, every section that names one of the
 * tools (plus data, orders and the terminal line), screenshot reading when there are pictures,
 * teaching when they ask to learn, and the closing rules.
 */
export function leanPrompt(full: string, tools: string[], opts: { images?: boolean; text?: string } = {}): string {
  const parts = full.split(/\n\n+/);
  if (parts.length < 3) return full;
  const head = parts[0]!;
  const tail = parts[parts.length - 1]!;
  const teach = /\b(teach|explain|learn|why|how do|what is|should i)\b/i.test(opts.text ?? "");
  const kept = parts.slice(1, -1).filter((s) => {
    if (ALWAYS.some((a) => s.startsWith(a))) return true;
    if (opts.images && s.startsWith("Chart screenshots")) return true;
    if (teach && s.startsWith("Teaching")) return true;
    return tools.some((t) => s.includes(t));
  });
  return [head, ...kept, tail].join("\n\n");
}

/** Turns kept in a slim request, and how long an older turn may run. The newest message is kept whole. */
export const LEAN_TURNS = 8;
export const LEAN_OLD_TURN_CHARS = 1_200;

/** The recent end of the conversation, older turns shortened; it still starts with the user. */
export function trimTurns<T extends { role: "user" | "assistant"; content: string }>(turns: T[]): T[] {
  let out = turns.slice(-LEAN_TURNS);
  while (out.length > 1 && out[0]!.role !== "user") out = out.slice(1);
  return out.map((t, i) =>
    i === out.length - 1 || t.content.length <= LEAN_OLD_TURN_CHARS ? t : { ...t, content: `${t.content.slice(0, LEAN_OLD_TURN_CHARS)}…` },
  );
}
