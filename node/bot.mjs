// Steady Meridian FX — live forex bot for predicted-forex-week-01.
//
// The race scores MPPM at gamma=10 over five trading-day splits, which
// punishes daily variance far more than it rewards raw return. So this bot
// keeps gross exposure small, spreads it over six major pairs, and lets two
// slow signals share the steering: an hourly EMA trend (fast 24h vs slow
// 96h, normalised by realised volatility) and a static carry tilt from
// approximate policy-rate differentials. Positions are volatility-scaled,
// rebalanced only outside a drift band, halved after a 1.5% drawdown and
// flattened after 2.5%. No orders go out during the daily 17:00 New York
// rollover pause or the New Year / weekend closure, no new risk is added
// on the final afternoon, and everything is flattened well before the
// 2027-01-04T22:00Z deadline reading.
//
// Every race order carries client_order_id mf1.<commit8>.<n> with a
// monotonically increasing counter kept in the state file, which also
// holds the equity peak and per-pair cooldowns. Preserve that file and
// never run two instances: judge liveness by the cycle line in the log.
//
// Prices come from Kraken's public hourly OHLC (no key needed);
// predicted.gg itself serves no quotes. Orders, account and positions use
// the predicted.gg HTTP API with CT_API_KEY from the environment.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const API = (process.env.PREDICTED_API_URL || 'https://predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY || '';
const COMMIT8 = process.env.RACE_COMMIT8 || 'devbuild';
const POLL_SEC = Number(process.env.POLL_INTERVAL_SEC || 180);
const DRY_RUN = process.env.DRY_RUN === '1';
const STATE_PATH = process.env.BOT_STATE || join(HERE, '..', '..', 'bot-state.json');

// symbol: predicted.gg instrument; kraken: public OHLC pair; carry: signed
// tilt in [-1, 1] for being long the base currency (rate differential);
// usdBase: base currency is USD, so one unit of qty is one dollar.
const PAIRS = [
  { symbol: 'EUR-USD.KRAKEN', kraken: 'EURUSD', carry: -0.45, usdBase: false },
  { symbol: 'GBP-USD.KRAKEN', kraken: 'GBPUSD', carry: -0.2, usdBase: false },
  { symbol: 'AUD-USD.KRAKEN', kraken: 'AUDUSD', carry: 0.05, usdBase: false },
  { symbol: 'USD-CAD.KRAKEN', kraken: 'USDCAD', carry: 0.1, usdBase: true },
  { symbol: 'USD-JPY.MASSIVE_FX', kraken: 'USDJPY', carry: 0.85, usdBase: true },
  { symbol: 'USD-CHF.MASSIVE_FX', kraken: 'USDCHF', carry: 0.55, usdBase: true },
];

const PER_PAIR_CAP = 0.045; // max |weight| per pair, fraction of equity
const GROSS_CAP = 0.2; // max summed |weight|
const GROSS_FLOOR = 0.07; // keep some skin in the game while signals are quiet
const BAND_FRAC = 0.006; // rebalance only when drift exceeds 0.6% of equity
const MAX_ORDER_FRAC = 0.12; // venue allows 25%; stay well inside
const COOLDOWN_MS = 100 * 60 * 1000; // per pair between rebalances
const NO_NEW_RISK_AT = Date.parse('2027-01-04T17:00:00Z');
const FLATTEN_AT = Date.parse('2027-01-04T19:30:00Z');
const DEADLINE = Date.parse('2027-01-04T22:00:00Z');

let state = { seq: 0, peakEquity: 0, lastTradeAt: {}, haltUntil: 0, cycles: 0 };
if (existsSync(STATE_PATH)) {
  try {
    state = { ...state, ...JSON.parse(readFileSync(STATE_PATH, 'utf8')) };
  } catch {
    // a corrupt state file must not stop the bot; counters restart
  }
}
function saveState() {
  writeFileSync(STATE_PATH, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o644 });
}
function log(msg) {
  console.log(`${new Date().toISOString()} ${msg}`);
}

async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: {
      authorization: `Bearer ${KEY}`,
      accept: 'application/json',
      'content-type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 240)}`);
  return JSON.parse(text);
}

// New York wall-clock parts, for the rollover pause and weekend closure.
function nyParts(now = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  return {
    weekday: parts.weekday,
    minutes: (Number(parts.hour) % 24) * 60 + Number(parts.minute),
  };
}

// Forex trades Sun 17:00 NY to Fri 17:00 NY, with a daily 16:55-17:15
// pause. New Year's Day 2027 falls on Friday, inside that weekend window.
const HOLIDAY_CLOSE = Date.parse('2026-12-31T22:00:00Z'); // Thu 17:00 NY
const HOLIDAY_OPEN = Date.parse('2027-01-03T22:00:00Z'); // Sun 17:00 NY

function marketOpen(now = new Date()) {
  if (now.getTime() >= HOLIDAY_CLOSE && now.getTime() < HOLIDAY_OPEN) return false;
  const { weekday, minutes } = nyParts(now);
  const close = 17 * 60;
  if (weekday === 'Sat') return false;
  if (weekday === 'Sun' && minutes < close) return false;
  if (weekday === 'Fri' && minutes >= close) return false;
  if (minutes >= close - 5 && minutes < close + 15) return false;
  return true;
}

async function hourlyCloses(krakenPair) {
  const url = `https://api.kraken.com/0/public/OHLC?pair=${krakenPair}&interval=60`;
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`kraken HTTP ${res.status} ${krakenPair}`);
  const body = await res.json();
  if (body.error?.length) throw new Error(`kraken ${krakenPair}: ${body.error.join(';')}`);
  const series = Object.values(body.result).find(Array.isArray);
  // candle: [time, open, high, low, close, vwap, volume, count]
  return series.map((c) => Number(c[4])).filter((v) => Number.isFinite(v) && v > 0);
}

function ema(values, span) {
  const k = 2 / (span + 1);
  let acc = values[0];
  for (const v of values.slice(1)) acc += k * (v - acc);
  return acc;
}

// Signed target weight for one pair from its hourly closes.
function targetWeight(pair, closes) {
  const fast = ema(closes.slice(-120), 24);
  const slow = ema(closes.slice(-240), 96);
  const rets = [];
  for (let i = Math.max(1, closes.length - 72); i < closes.length; i += 1) {
    rets.push(Math.log(closes[i] / closes[i - 1]));
  }
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const hourlyVol = Math.sqrt(rets.reduce((a, r) => a + (r - mean) ** 2, 0) / rets.length) || 0.001;
  // trend in units of a day's typical move, squashed to [-1, 1]
  const trendZ = Math.log(fast / slow) / (hourlyVol * Math.sqrt(24));
  const trend = Math.tanh(trendZ * 1.6);
  const signal = 0.68 * trend + 0.32 * pair.carry;
  // calm pairs may carry a little more; jumpy pairs are scaled down
  const volScale = Math.min(1.15, Math.max(0.45, 0.0016 / hourlyVol));
  const weight = PER_PAIR_CAP * signal * volScale;
  return Math.max(-PER_PAIR_CAP, Math.min(PER_PAIR_CAP, weight));
}

async function placeOrder(order) {
  state.seq += 1;
  const tagged = { ...order, client_order_id: `mf1.${COMMIT8}.${state.seq}` };
  saveState();
  if (DRY_RUN) {
    log(`dry-run order ${JSON.stringify(tagged)}`);
    return { order: { filled_qty: '0' } };
  }
  const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(tagged) });
  log(
    `order ${tagged.side} ${tagged.symbol} qty=${tagged.qty} ` +
      `tag=${tagged.client_order_id} filled=${accepted.order?.filled_qty ?? '?'}`,
  );
  return accepted;
}

// Move one pair toward its target dollar exposure. Quantities are floored
// to 6 decimals (venue increments are 1e-8 on Kraken pairs, 1 on Massive;
// a whole-unit floor is applied for the Massive pairs via qtyStep).
async function tradeToward(pair, price, heldQty, targetUsd, equity, force) {
  const usdPerUnit = pair.usdBase ? 1 : price;
  const heldUsd = heldQty * usdPerUnit;
  const deltaUsd = targetUsd - heldUsd;
  const band = Math.max(250, equity * BAND_FRAC);
  if (!force && Math.abs(deltaUsd) < band) return 0;
  if (!force && Date.now() - (state.lastTradeAt[pair.symbol] || 0) < COOLDOWN_MS) return 0;

  let qty;
  let side;
  const crossingFlat =
    heldQty !== 0 && Math.sign(targetUsd) !== Math.sign(heldUsd) && Math.abs(targetUsd) > 1;
  if (force && Math.abs(targetUsd) < 1 && heldQty !== 0) {
    // flatten: sell/buy back exactly what is held
    side = heldQty > 0 ? 'sell' : 'buy';
    qty = Math.abs(heldQty);
  } else if (crossingFlat) {
    // close first; the next cycle opens the other side
    side = heldQty > 0 ? 'sell' : 'buy';
    qty = Math.abs(heldQty);
  } else {
    const capped = Math.max(-equity * MAX_ORDER_FRAC, Math.min(equity * MAX_ORDER_FRAC, deltaUsd));
    side = capped > 0 ? 'buy' : 'sell';
    qty = Math.abs(capped) / usdPerUnit;
  }
  const step = pair.symbol.endsWith('.MASSIVE_FX') ? 1 : 1e-6;
  qty = Math.floor(qty / step) * step;
  if (qty <= 0) return 0;
  const qtyText = step === 1 ? String(Math.round(qty)) : qty.toFixed(6);

  try {
    await placeOrder({
      symbol: pair.symbol,
      asset_class: 'fx',
      side,
      type: 'market',
      qty: qtyText,
      time_in_force: 'gtc',
    });
    state.lastTradeAt[pair.symbol] = Date.now();
    saveState();
    return 1;
  } catch (err) {
    log(`${pair.symbol} order refused: ${err.message}`);
    return 0;
  }
}

async function cycle() {
  state.cycles += 1;
  const now = Date.now();
  if (now >= DEADLINE) {
    log('cycle past deadline; idle');
    return;
  }
  const account = await api('/v1/account');
  const equity = Number(account.equity ?? account.cash ?? 0);
  if (!Number.isFinite(equity) || equity <= 0) throw new Error('equity unavailable');
  state.peakEquity = Math.max(state.peakEquity, equity);
  const drawdown = state.peakEquity > 0 ? 1 - equity / state.peakEquity : 0;

  const posBody = await api('/v1/positions');
  const held = new Map();
  for (const p of posBody.items || []) {
    held.set(String(p.symbol), Number(p.qty ?? 0));
  }

  if (!marketOpen()) {
    log(
      `cycle equity=${equity.toFixed(2)} market=closed positions=${held.size} ` +
        `dd=${(drawdown * 100).toFixed(2)}% seq=${state.seq}`,
    );
    saveState();
    return;
  }

  const flattening = now >= FLATTEN_AT || now < state.haltUntil;
  let riskScale = 1;
  if (drawdown >= 0.025 && !flattening) {
    state.haltUntil = now + 12 * 3600 * 1000;
    log(`drawdown ${(drawdown * 100).toFixed(2)}% hit 2.5%: flatten and pause 12h`);
  } else if (drawdown >= 0.015) {
    riskScale = 0.5;
  }

  const plans = [];
  for (const pair of PAIRS) {
    try {
      const closes = await hourlyCloses(pair.kraken);
      const price = closes[closes.length - 1];
      let weight = flattening || now >= state.haltUntil ? 0 : targetWeight(pair, closes) * riskScale;
      if (now >= NO_NEW_RISK_AT && !flattening) {
        // final afternoon: only shrink toward flat, never add
        const heldUsd = (held.get(pair.symbol) || 0) * (pair.usdBase ? 1 : price);
        if (Math.abs(weight * equity) > Math.abs(heldUsd)) weight = heldUsd / equity;
      }
      plans.push({ pair, price, weight });
    } catch (err) {
      log(`${pair.symbol} price fetch failed: ${err.message}`);
    }
  }

  // Participation floor and gross cap, applied by uniform scaling so the
  // relative tilts survive.
  const gross = plans.reduce((a, p) => a + Math.abs(p.weight), 0);
  if (!flattening && gross > 0 && gross < GROSS_FLOOR) {
    const lift = GROSS_FLOOR / gross;
    for (const p of plans) {
      p.weight = Math.max(-PER_PAIR_CAP, Math.min(PER_PAIR_CAP, p.weight * lift));
    }
  } else if (gross > GROSS_CAP) {
    const cut = GROSS_CAP / gross;
    for (const p of plans) p.weight *= cut;
  }

  let orders = 0;
  let grossHeld = 0;
  for (const plan of plans) {
    const heldQty = held.get(plan.pair.symbol) || 0;
    grossHeld += Math.abs(heldQty * (plan.pair.usdBase ? 1 : plan.price));
    orders += await tradeToward(
      plan.pair,
      plan.price,
      heldQty,
      plan.weight * equity,
      equity,
      flattening || now >= state.haltUntil,
    );
  }
  log(
    `cycle equity=${equity.toFixed(2)} gross=${((grossHeld / equity) * 100).toFixed(1)}% ` +
      `positions=${held.size} orders=${orders} dd=${(drawdown * 100).toFixed(2)}% seq=${state.seq}` +
      (flattening ? ' flattening' : ''),
  );
  saveState();
}

if (!KEY && !DRY_RUN) {
  console.error('CT_API_KEY is required');
  process.exit(1);
}
log(`steady-meridian-fx starting commit8=${COMMIT8} poll=${POLL_SEC}s dry=${DRY_RUN}`);
for (;;) {
  try {
    await cycle();
  } catch (err) {
    log(`cycle failed: ${err.message}`);
  }
  await new Promise((resolve) => setTimeout(resolve, POLL_SEC * 1000));
}
