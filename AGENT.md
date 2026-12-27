# Maintainer notes: predicted-forex-week-01

Guidance for AI coding agents working on this entry.

## Layout

- `main.ts` — sandbox entrypoint only. It copies `PREDICTED.json` from the
  repository root into `MAKEFUN_OUTPUT_DIR` (falling back to `/output`),
  byte for byte, and does nothing else: standard library only, no network.
- `node/bind.mjs` — creates the binding receipt. It derives the
  deterministic nonce
  `mf1:<base32(sha256("makefun predicted bind v1\n" + slug + "\n" +
  makefunAccountId + "\n" + agentId))[:40]>`, parks a single BTC-USD limit
  buy that can never fill with that nonce attached, and stores
  `{handle, order, receipt}` as `PREDICTED.json` at the repository root.
- `node/bot.mjs` — the live Steady Meridian FX bot.

## Bot operation

Configuration arrives through the environment: `CT_API_KEY`,
`PREDICTED_API_URL` (default `https://predicted.gg`), `RACE_COMMIT8`,
`POLL_INTERVAL_SEC`, `BOT_STATE` and `DRY_RUN`. Every race order carries
the tag `mf1.<commit8>.<n>`; the counter is kept in the state file, so
preserve that file and never run two instances at once.

Strategy summary: six major pairs, an hourly EMA trend blended with a
carry tilt, volatility-scaled sizing under a small gross cap, drift-band
rebalancing, halving then flattening as drawdown deepens, silence during
the 17:00 New York rollover pause and the New Year/weekend closure, and
a flat book before the 2027-01-04T22:00Z deadline. Kraken's public hourly
OHLC supplies prices; orders go to predicted.gg's paper API.

## Ground rules

- Keys, claim codes and the bot state file must never be committed.
- The agent's custom display name and avatar stay in place through the
  deadline.
