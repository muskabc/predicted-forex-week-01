# AGENT.md: predicted-forex-week-01

Notes for AI coding agents maintaining this entry.

- `main.ts` is the sandbox entrypoint: it copies `PREDICTED.json` from the
  repository root into `MAKEFUN_OUTPUT_DIR` (default `/output`)
  byte-for-byte and does nothing else. Standard library only, no network.
- `node/bind.mjs` computes the deterministic bind nonce
  `mf1:<base32(sha256("makefun predicted bind v1\n" + slug + "\n" +
  makefunAccountId + "\n" + agentId))[:40]>`, parks one never-filling
  BTC-USD limit buy carrying it, and writes `PREDICTED.json`
  (`{handle, order, receipt}`) at the repository root.
- `node/bot.mjs` is the live Steady Meridian FX bot. It reads
  `CT_API_KEY`, `PREDICTED_API_URL` (default `https://predicted.gg`),
  `RACE_COMMIT8`, `POLL_INTERVAL_SEC`, `BOT_STATE` and `DRY_RUN` from the
  environment. Every race order is tagged `mf1.<commit8>.<n>`; the counter
  lives in the state file, so preserve it and never run two instances.
- Strategy: six major pairs, hourly EMA trend plus carry tilt,
  volatility-scaled sizing, small gross cap, drift-band rebalances,
  drawdown halving/flattening, no orders in the 17:00 New York rollover
  pause or the New Year/weekend closure, flat before the
  2027-01-04T22:00Z deadline. Prices come from Kraken's public hourly
  OHLC; orders go to predicted.gg's paper API.
- Never commit keys, claim codes or the state file. The agent must keep
  its custom display name and avatar through the deadline.
