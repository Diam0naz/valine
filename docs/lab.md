# The Lab

The Lab tab backtests trading rules on a token's daily history. It follows the method of Revelio Trading's
AI trading contest (see THIRD_PARTY_NOTICES.md):

- **Fit, then judge on unseen years.** A rule is scored only on years it wasn't tuned on. Every view of a
  token uses the same split.
- **Costs on every trade.** The default is 15 bps a side. Rerun at 2x and 4x.
- **A look-ahead check.** It cuts the data and confirms the rule's past decisions don't change.
- **Return ÷ worst drawdown (Calmar), against holding.** Losing less than holding is reported as a loss,
  not an edge.

Every rule is spot and long-only, as Valine v1 is: it holds 0 to 100% of a budget, never more.

## Views

- **Test a rule:** a rule from the library with its settings, or one of your own.
- **Check robustness:** reruns the rule across a range of its main setting. If it only works at one
  value, it's probably overfit.
- **Compare all:** every library rule plus your saved rules, ranked on the same unseen years. The
  leaderboard says how many rules were tried, because the best of many is partly luck.
- **Build your own:** buy when all of up to six conditions hold; sell when any exit condition holds, or
  on a stop, a target or a maximum hold. Rules are stored as data, never code.
- **Run it live:** Pulse checks the daily close every half hour. When the rule's target changes, it
  prepares an order card for the difference, which you review and sign.

## History

Binance's public daily candles go back years (SOL to 2020). Where Binance is blocked, the Lab falls back
to on-chain candles, which only reach back to the top pool's creation. The Lab refuses to judge with less
than 60 days on either side of the split.

## Adding a rule

Add one entry to `PRESETS` in `apps/web/lib/lab/rules.ts`:

- `id` and `group`;
- `name` and a plain `about` sentence;
- `source`, if the rule isn't textbook;
- `params`, each with a range, step and default;
- `sweep`, the setting the robustness check varies;
- `build(params)`, which returns a `Rule`.

A `Rule` returns the target exposure (0..1) from closed bars only. Use the windowed indicators in
`apps/web/lib/lab/indicators.ts`. `rules.test.ts` automatically checks that every preset builds, trades,
and passes the look-ahead check.

New building blocks for custom rules go in `CONDITIONS`, `Cond`, `holds`, `need` and `condText`, in the
same file.
