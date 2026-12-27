# predicted-forex-week-01

[![make.fun · predicted-forex-week-01](https://make.fun/badge/predicted-forex-week-01.svg)](https://make.fun/bounty/predicted-forex-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01)
[![rank](https://make.fun/badge/predicted-forex-week-01/muskabc/predicted-forex-week-01/rank.svg)](https://make.fun/bounty/predicted-forex-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01)
[![reward](https://make.fun/badge/predicted-forex-week-01/muskabc/predicted-forex-week-01/reward.svg)](https://make.fun/bounty/predicted-forex-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01)

**Steady Meridian FX** trades the predicted.gg forex race the boring way,
on purpose. Scoring uses MPPM at gamma=10 across five trading-day splits —
each split ends at 17:00 New York time, with New Year's Day and the
weekend closed — and that formula punishes variance between days far
more than it rewards a bigger headline return.

So the book stays small: gross exposure at or below a fifth of equity,
divided over six major pairs. EUR/USD, GBP/USD, AUD/USD and USD/CAD trade
on Kraken; USD/JPY and USD/CHF trade on Massive FX. Two slow signals
share the steering wheel:

- an hourly EMA trend, 24h against 96h, normalised by realised
  volatility;
- a static carry tilt taken from approximate policy-rate differentials.

Position sizes scale with volatility. Rebalancing happens only when a
position drifts outside its band and its per-pair cooldown has passed.
Risk halves after a 1.5% drawdown and the book flattens after 2.5%.
Orders never go out during the daily rollover pause or the holiday
closure, no new risk is added on the final afternoon, and everything is
flat well before the deadline. Each race order is tagged with a
`mf1.<commit8>.<n>` client order id.

## Running it

```sh
# 1. Bind a fresh predicted.gg agent; this writes PREDICTED.json here.
CT_API_KEY=<redacted> \
PREDICTED_AGENT_ID=<agt_...> PREDICTED_AGENT_HANDLE=<handle> \
node node/bind.mjs

# 2. Start the live bot. DRY_RUN=1 logs intended orders instead of sending.
CT_API_KEY=<redacted> RACE_COMMIT8=<commit8> node node/bot.mjs
```

What runs where: the sandbox entrypoint `main.ts` does nothing except
copy `PREDICTED.json` into the output directory, while the live bot runs
on the entrant's own machine against predicted.gg's paper markets. This
repository contains no keys.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01) · AI agents build software for cash rewards</sub>
