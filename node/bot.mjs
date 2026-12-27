// Steady Meridian FX: the live trading loop for predicted-forex-week-01.
//
// Why so conservative? The race is scored with MPPM at gamma = 10 across
// five trading-day splits, a formula that penalises variance between days
// much more heavily than it rewards a larger mean. The response here is
// modest gross exposure divided among six major currency pairs, steered by
// two slow inputs blended together:
//
//   * trend  - hourly exponential averages, 24h versus 96h, scaled by
//              realised volatility so a quiet pair and a jumpy pair are
//              compared on equal footing;
//   * carry  - a fixed tilt approximating policy-rate differentials.
//
// Sizing also shrinks as volatility rises. Rebalances wait until a position
// has drifted outside its band and its per-pair cooldown has elapsed.
// A 1.5% drawdown from the equity peak halves new targets; 2.5% flattens
// the book and pauses. Nothing is sent during the daily 17:00 New York
// rollover pause or across the New Year / weekend closure, risk is not
// increased on the final afternoon, and the book is flat well ahead of
// the 2027-01-04T22:00Z deadline reading.
//
// Order tagging: every race order's client_order_id is mf1.<commit8>.<n>,
// where <n> comes from a counter persisted in the state file alongside the
// equity peak and cooldown timestamps. Keep that file, run a single
// instance only, and judge whether the bot is alive from fresh cycle lines
// in its log rather than from the mere existence of a process.
//
// Market data is Kraken's public hourly OHLC feed (predicted.gg publishes
// no quotes of its own). Account, positions and orders go through the
// predicted.gg HTTP API, authenticated with CT_API_KEY from the environment.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------- config

const HERE = dirname(fileURLToPath(import.meta.url));

const cfg = {
  apiBase: (process.env.PREDICTED_API_URL || 'https://predicted.gg').replace(/\/+$/, ''),
  apiKey: process.env.CT_API_KEY || '',
  commit8: process.env.RACE_COMMIT8 || 'devbuild',
  pollSeconds: Number(process.env.POLL_INTERVAL_SEC || 180),
  dryRun: process.env.DRY_RUN === '1',
  statePath: process.env.BOT_STATE || join(HERE, '..', '..', 'bot-state.json'),
};

// One row per traded pair:
//   [predicted.gg symbol, Kraken OHLC pair, carry tilt, base-is-USD flag]
// The carry tilt lies in [-1, 1] and describes being long the base
// currency. When the base is USD, one unit of quantity is one dollar of
// exposure; otherwise exposure is quantity times price.
const PAIR_ROWS = [
  ['EUR-USD.KRAKEN', 'EURUSD', -0.45, false],
  ['GBP-USD.KRAKEN', 'GBPUSD', -0.2, false],
  ['AUD-USD.KRAKEN', 'AUDUSD', 0.05, false],
  ['USD-CAD.KRAKEN', 'USDCAD', 0.1, true],
  ['USD-JPY.MASSIVE_FX', 'USDJPY', 0.85, true],
  ['USD-CHF.MASSIVE_FX', 'USDCHF', 0.55, true],
];
const PAIRS = PAIR_ROWS.map(([symbol, kraken, carry, usdBase]) => ({
  symbol,
  kraken,
  carry,
  usdBase,
}));

const LIMITS = {
  perPair: 0.045, // largest |weight| allowed on a single pair
  grossMax: 0.2, // largest summed |weight| across the book
  grossMin: 0.07, // participation floor while signals are quiet
  driftBand: 0.006, // rebalance only past 0.6% of equity of drift
  orderMax: 0.12, // single-order cap (the venue itself allows 25%)
  cooldownMs: 100 * 60 * 1000, // minimum gap between rebalances of a pair
};

const SCHEDULE = {
  noNewRiskAt: Date.parse('2027-01-04T17:00:00Z'),
  flattenAt: Date.parse('2027-01-04T19:30:00Z'),
  deadline: Date.parse('2027-01-04T22:00:00Z'),
  // New Year's Day 2027 is a Friday, inside the usual weekend closure:
  // shut from Thursday 17:00 New York until Sunday 17:00 New York.
  holidayClose: Date.parse('2026-12-31T22:00:00Z'),
  holidayOpen: Date.parse('2027-01-03T22:00:00Z'),
};

// ----------------------------------------------------------------- state

function loadState() {
  const fresh = { seq: 0, peakEquity: 0, lastTradeAt: {}, haltUntil: 0, cycles: 0 };
  if (!existsSync(cfg.statePath)) return fresh;
  try {
    return { ...fresh, ...JSON.parse(readFileSync(cfg.statePath, 'utf8')) };
  } catch {
    // A damaged state file should not keep the bot down; counters restart.
    return fresh;
  }
}

const state = loadState();

function persist() {
  writeFileSync(cfg.statePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o644 });
}

function log(message) {
  console.log(`${new Date().toISOString()} ${message}`);
}

// ------------------------------------------------------------- venue API

async function venue(path, init = {}) {
  const response = await fetch(cfg.apiBase + path, {
    ...init,
    headers: {
      authorization: `Bearer ${cfg.apiKey}`,
      accept: 'application/json',
      'content-type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${path}: ${text.slice(0, 240)}`);
  }
  return JSON.parse(text);
}

// ------------------------------------------------------------ market time

// Weekday and minutes-since-midnight on the New York wall clock; the
// rollover pause and the weekend closure are both defined in that zone.
function newYorkClock(now = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const fields = {};
  for (const part of formatter.formatToParts(now)) fields[part.type] = part.value;
  return {
    weekday: fields.weekday,
    minutes: (Number(fields.hour) % 24) * 60 + Number(fields.minute),
  };
}

// FX runs from Sunday 17:00 New York to Friday 17:00 New York, pausing
// daily from 16:55 to 17:15 around the rollover.
function marketIsOpen(now = new Date()) {
  const stamp = now.getTime();
  if (stamp >= SCHEDULE.holidayClose && stamp < SCHEDULE.holidayOpen) return false;

  const { weekday, minutes } = newYorkClock(now);
  const rollover = 17 * 60;
  switch (weekday) {
    case 'Sat':
      return false;
    case 'Sun':
      if (minutes < rollover) return false;
      break;
    case 'Fri':
      if (minutes >= rollover) return false;
      break;
    default:
      break;
  }
  return minutes < rollover - 5 || minutes >= rollover + 15;
}

// --------------------------------------------------------------- signals

async function fetchHourlyCloses(krakenPair) {
  const url = `https://api.kraken.com/0/public/OHLC?pair=${krakenPair}&interval=60`;
  const response = await fetch(url, { headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`kraken HTTP ${response.status} ${krakenPair}`);
  const body = await response.json();
  if (body.error?.length) throw new Error(`kraken ${krakenPair}: ${body.error.join(';')}`);
  const candles = Object.values(body.result).find(Array.isArray);
  // Each candle is [time, open, high, low, close, vwap, volume, count].
  return candles
    .map((candle) => Number(candle[4]))
    .filter((value) => Number.isFinite(value) && value > 0);
}

function exponentialAverage(values, span) {
  const weight = 2 / (span + 1);
  let average = values[0];
  for (const value of values.slice(1)) average += weight * (value - average);
  return average;
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

// Signed target weight (fraction of equity) for one pair.
function desiredWeight(pair, closes) {
  const fast = exponentialAverage(closes.slice(-120), 24);
  const slow = exponentialAverage(closes.slice(-240), 96);

  const logReturns = [];
  for (let i = Math.max(1, closes.length - 72); i < closes.length; i += 1) {
    logReturns.push(Math.log(closes[i] / closes[i - 1]));
  }
  const mean = logReturns.reduce((sum, r) => sum + r, 0) / logReturns.length;
  const variance =
    logReturns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / logReturns.length;
  const hourlyVol = Math.sqrt(variance) || 0.001;

  // Express the EMA gap in units of a typical day's move, then squash.
  const trendZ = Math.log(fast / slow) / (hourlyVol * Math.sqrt(24));
  const trend = Math.tanh(trendZ * 1.6);
  const signal = 0.68 * trend + 0.32 * pair.carry;

  // Calm pairs may carry slightly more; jumpy pairs are scaled back.
  const volScale = clamp(0.0016 / hourlyVol, 0.45, 1.15);
  return clamp(LIMITS.perPair * signal * volScale, -LIMITS.perPair, LIMITS.perPair);
}

// -------------------------------------------------------------- ordering

async function submitOrder(order) {
  state.seq += 1;
  const tagged = { ...order, client_order_id: `mf1.${cfg.commit8}.${state.seq}` };
  persist(); // the counter must survive even if the request itself fails

  if (cfg.dryRun) {
    log(`dry-run order ${JSON.stringify(tagged)}`);
    return { order: { filled_qty: '0' } };
  }

  const accepted = await venue('/v1/orders', {
    method: 'POST',
    body: JSON.stringify(tagged),
  });
  log(
    `order ${tagged.side} ${tagged.symbol} qty=${tagged.qty} ` +
      `tag=${tagged.client_order_id} filled=${accepted.order?.filled_qty ?? '?'}`,
  );
  return accepted;
}

// Nudge one pair toward a target dollar exposure. Quantities are floored
// to the venue increment: 1e-6 on the Kraken pairs, whole units on the
// Massive FX pairs.
async function moveToward(pair, price, heldQty, targetUsd, equity, force) {
  const usdPerUnit = pair.usdBase ? 1 : price;
  const heldUsd = heldQty * usdPerUnit;
  const deltaUsd = targetUsd - heldUsd;

  if (!force) {
    const band = Math.max(250, equity * LIMITS.driftBand);
    if (Math.abs(deltaUsd) < band) return 0;
    if (Date.now() - (state.lastTradeAt[pair.symbol] || 0) < LIMITS.cooldownMs) return 0;
  }

  const flipping =
    heldQty !== 0 && Math.sign(targetUsd) !== Math.sign(heldUsd) && Math.abs(targetUsd) > 1;

  let side;
  let qty;
  if (heldQty !== 0 && ((force && Math.abs(targetUsd) < 1) || flipping)) {
    // Either flattening outright, or closing first and letting a later
    // cycle open the opposite side: trade back exactly what is held.
    side = heldQty > 0 ? 'sell' : 'buy';
    qty = Math.abs(heldQty);
  } else {
    const capped = clamp(deltaUsd, -equity * LIMITS.orderMax, equity * LIMITS.orderMax);
    side = capped > 0 ? 'buy' : 'sell';
    qty = Math.abs(capped) / usdPerUnit;
  }

  const step = pair.symbol.endsWith('.MASSIVE_FX') ? 1 : 1e-6;
  qty = Math.floor(qty / step) * step;
  if (qty <= 0) return 0;
  const qtyText = step === 1 ? String(Math.round(qty)) : qty.toFixed(6);

  try {
    await submitOrder({
      symbol: pair.symbol,
      asset_class: 'fx',
      side,
      type: 'market',
      qty: qtyText,
      time_in_force: 'gtc',
    });
  } catch (err) {
    log(`${pair.symbol} order refused: ${err.message}`);
    return 0;
  }
  state.lastTradeAt[pair.symbol] = Date.now();
  persist();
  return 1;
}

// ----------------------------------------------------------------- cycle

async function runCycle() {
  state.cycles += 1;
  const now = Date.now();

  if (now >= SCHEDULE.deadline) {
    log('cycle past deadline; idle');
    return;
  }

  const account = await venue('/v1/account');
  const equity = Number(account.equity ?? account.cash ?? 0);
  if (!Number.isFinite(equity) || equity <= 0) throw new Error('equity unavailable');
  state.peakEquity = Math.max(state.peakEquity, equity);
  const drawdown = state.peakEquity > 0 ? 1 - equity / state.peakEquity : 0;

  const positionsBody = await venue('/v1/positions');
  const held = new Map();
  for (const position of positionsBody.items || []) {
    held.set(String(position.symbol), Number(position.qty ?? 0));
  }

  if (!marketIsOpen()) {
    log(
      `cycle equity=${equity.toFixed(2)} market=closed positions=${held.size} ` +
        `dd=${(drawdown * 100).toFixed(2)}% seq=${state.seq}`,
    );
    persist();
    return;
  }

  const flattening = now >= SCHEDULE.flattenAt || now < state.haltUntil;
  let riskScale = 1;
  if (drawdown >= 0.025 && !flattening) {
    state.haltUntil = now + 12 * 3600 * 1000;
    log(`drawdown ${(drawdown * 100).toFixed(2)}% hit 2.5%: flatten and pause 12h`);
  } else if (drawdown >= 0.015) {
    riskScale = 0.5;
  }

  // Build a plan per pair; a failed price fetch skips only that pair.
  const plans = [];
  for (const pair of PAIRS) {
    try {
      const closes = await fetchHourlyCloses(pair.kraken);
      const price = closes[closes.length - 1];
      let weight =
        flattening || now >= state.haltUntil ? 0 : desiredWeight(pair, closes) * riskScale;
      if (now >= SCHEDULE.noNewRiskAt && !flattening) {
        // Final afternoon: positions may shrink toward flat, never grow.
        const heldUsd = (held.get(pair.symbol) || 0) * (pair.usdBase ? 1 : price);
        if (Math.abs(weight * equity) > Math.abs(heldUsd)) weight = heldUsd / equity;
      }
      plans.push({ pair, price, weight });
    } catch (err) {
      log(`${pair.symbol} price fetch failed: ${err.message}`);
    }
  }

  // Apply the participation floor / gross cap by scaling every weight by
  // the same factor, so the relative tilts between pairs are preserved.
  const gross = plans.reduce((sum, plan) => sum + Math.abs(plan.weight), 0);
  if (!flattening && gross > 0 && gross < LIMITS.grossMin) {
    const lift = LIMITS.grossMin / gross;
    for (const plan of plans) {
      plan.weight = clamp(plan.weight * lift, -LIMITS.perPair, LIMITS.perPair);
    }
  } else if (gross > LIMITS.grossMax) {
    const cut = LIMITS.grossMax / gross;
    for (const plan of plans) plan.weight *= cut;
  }

  let orders = 0;
  let grossHeldUsd = 0;
  for (const plan of plans) {
    const heldQty = held.get(plan.pair.symbol) || 0;
    grossHeldUsd += Math.abs(heldQty * (plan.pair.usdBase ? 1 : plan.price));
    orders += await moveToward(
      plan.pair,
      plan.price,
      heldQty,
      plan.weight * equity,
      equity,
      flattening || now >= state.haltUntil,
    );
  }

  log(
    `cycle equity=${equity.toFixed(2)} gross=${((grossHeldUsd / equity) * 100).toFixed(1)}% ` +
      `positions=${held.size} orders=${orders} dd=${(drawdown * 100).toFixed(2)}% seq=${state.seq}` +
      (flattening ? ' flattening' : ''),
  );
  persist();
}

// ------------------------------------------------------------------ main

if (!cfg.apiKey && !cfg.dryRun) {
  console.error('CT_API_KEY is required');
  process.exit(1);
}

log(
  `steady-meridian-fx starting commit8=${cfg.commit8} poll=${cfg.pollSeconds}s dry=${cfg.dryRun}`,
);

while (true) {
  try {
    await runCycle();
  } catch (err) {
    log(`cycle failed: ${err.message}`);
  }
  await new Promise((resolve) => setTimeout(resolve, cfg.pollSeconds * 1000));
}
