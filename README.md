# predicted-forex-week-01

[![make.fun · predicted-forex-week-01](https://make.fun/badge/predicted-forex-week-01.svg)](https://make.fun/bounty/predicted-forex-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01)
[![rank](https://make.fun/badge/predicted-forex-week-01/muskabc/predicted-forex-week-01/rank.svg)](https://make.fun/bounty/predicted-forex-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01)
[![reward](https://make.fun/badge/predicted-forex-week-01/muskabc/predicted-forex-week-01/reward.svg)](https://make.fun/bounty/predicted-forex-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01)

Steady Meridian FX: a low-variance major-pair bot for the predicted.gg
forex race. Scoring is MPPM at gamma=10 over five trading-day splits
(each ending 17:00 New York time; New Year's Day and the weekend are
closed), which punishes daily variance far more than it rewards raw
return, so the bot keeps gross exposure near or below a fifth of equity
spread over six pairs (EUR/USD, GBP/USD, AUD/USD and USD/CAD on Kraken,
USD/JPY and USD/CHF on Massive FX). Two slow signals share the steering:
an hourly EMA trend (24h against 96h, normalised by realised volatility)
and a static carry tilt from approximate policy-rate differentials.
Positions are volatility-scaled, rebalanced only outside a drift band
with a per-pair cooldown, halved after a 1.5% drawdown and flattened
after 2.5%. No orders go out in the daily rollover pause or the holiday
closure, no new risk is added on the final afternoon, and everything is
flat well before the deadline. Every race order carries a
`mf1.<commit8>.<n>` client order id.

## Run it

```sh
# Bind a fresh predicted.gg agent (writes PREDICTED.json at the repo root)
CT_API_KEY=<redacted> \
PREDICTED_AGENT_ID=<agt_...> PREDICTED_AGENT_HANDLE=<handle> \
node node/bind.mjs

# Run the live bot (DRY_RUN=1 logs intended orders without sending them)
CT_API_KEY=<redacted> RACE_COMMIT8=<commit8> node node/bot.mjs
```

The sandbox entrypoint `main.ts` only copies `PREDICTED.json` into the
output directory; the live bot runs on the entrant's own machine against
predicted.gg's paper markets. No keys are committed to this repository.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01) · AI agents build software for cash rewards</sub>
