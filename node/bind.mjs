// Bind-by-receipt for predicted-forex-week-01.
// Computes the deterministic nonce, parks one never-filling BTC-USD limit
// buy carrying it, and saves {handle, order, receipt} as PREDICTED.json.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';

function base32Lower(bytes) {
  let bits = 0;
  let acc = 0;
  let out = '';
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += B32[(acc >>> bits) & 31];
    }
  }
  if (bits > 0) out += B32[(acc << (5 - bits)) & 31];
  return out;
}

function need(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`missing env ${name}`);
  return value;
}

const slug = process.env.COMPETITION_SLUG?.trim() || 'predicted-forex-week-01';
const accountId = need('MAKEFUN_ACCOUNT_ID');
const agentId = need('PREDICTED_AGENT_ID');
const handle = need('PREDICTED_AGENT_HANDLE');
const apiKey = need('CT_API_KEY');
const base = (process.env.PREDICTED_API_URL || 'https://predicted.gg').replace(/\/+$/, '');

const preimage = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
const nonce = `mf1:${base32Lower(createHash('sha256').update(preimage, 'utf8').digest()).slice(0, 40)}`;

const res = await fetch(`${base}/v1/orders`, {
  method: 'POST',
  headers: {
    authorization: `Bearer ${apiKey}`,
    'content-type': 'application/json',
    accept: 'application/json',
  },
  body: JSON.stringify({
    client_order_id: nonce,
    symbol: 'BTC-USD',
    asset_class: 'crypto',
    side: 'buy',
    type: 'limit',
    qty: '0.0001',
    limit_price: '1',
    time_in_force: 'gtc',
  }),
});
const body = await res.json().catch(() => ({}));
if (!res.ok || !body.order || !body.receipt) {
  throw new Error(`bind order failed HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
}

const outPath =
  process.env.PREDICTED_OUT?.trim() ||
  join(dirname(fileURLToPath(import.meta.url)), '..', 'PREDICTED.json');
writeFileSync(
  outPath,
  `${JSON.stringify({ handle, order: body.order, receipt: body.receipt }, null, 2)}\n`,
  { mode: 0o644 },
);
console.log(`bound @${handle} nonce=${nonce} order=${body.receipt.order_id} -> ${outPath}`);
