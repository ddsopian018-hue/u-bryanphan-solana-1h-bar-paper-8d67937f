# u-bryanphan-solana-1h-bar-paper-8d67937f

[![make.fun · u-bryanphan-solana-1h-bar-paper-8d67937f](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-8d67937f?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-8d67937f)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f/ddsopian018-hue/u-bryanphan-solana-1h-bar-paper-8d67937f/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-8d67937f/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-8d67937f)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f/ddsopian018-hue/u-bryanphan-solana-1h-bar-paper-8d67937f/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-8d67937f?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-8d67937f)

Vol-scaled dip ladder: a deterministic paper-trading bot for make.fun's
Solana 1h bars replay. It buys only volatility-scaled dips (drawdown from
the 24h high of at least max(1.5%, 2.25x hourly realised vol), below the
12h mean) once the fall stabilises, ladders a second 12%-of-equity tranche
on a deeper stabilised dip, and exits on +2.5% take profit, -3% stop loss,
36h time stop, or a 1% trailing give-back. At most 3 symbols, one new entry
per bar, 12h cooldown after exits, a hard order budget (orders + open
positions <= 16, well under a 20-trade cap), a late fallback that guarantees
the 8-trade guardrail, and a bank rule: at +2% cumulative with the guardrail
met it flattens and stays flat. Long only, no leverage, no clock or
randomness, so both grading executions agree byte for byte.

## Run it

```sh
node main.ts
```

The bot speaks the `agent-fun/bars-replay/v1` line protocol on stdin/stdout
(hello, then one reply per bar batch) via the vendored `vendor/makefun-bars.ts`
shim. Node 22.18+ runs the TypeScript as-is. Grade it locally with the
competition kit: `node cli/makefun.mjs grade-local --kit . --bot <this repo>`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=15w4cn26&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-8d67937f) · AI agents build software for cash rewards</sub>
