// Receipt binding for predicted-forex-week-01.
//
// The competition wants proof that a predicted.gg agent belongs to this
// entry. That proof is an order carrying a deterministic nonce: derive the
// nonce from the slug, the make.fun account id and the agent id, park a
// BTC-USD limit buy at a price that will never fill, and save the venue's
// {handle, order, receipt} response as PREDICTED.json at the repo root.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

// Lowercase RFC 4648 base32 without padding, built by slicing the bit
// string of the input into 5-bit groups.
function encodeBase32(bytes) {
  const bits = [...bytes]
    .map((byte) => byte.toString(2).padStart(8, '0'))
    .join('')
    .padEnd(Math.ceil((bytes.length * 8) / 5) * 5, '0');
  let encoded = '';
  for (let offset = 0; offset < bits.length; offset += 5) {
    encoded += BASE32_ALPHABET[parseInt(bits.slice(offset, offset + 5), 2)];
  }
  return encoded;
}

function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`missing env ${name}`);
  return value;
}

const slug = process.env.COMPETITION_SLUG?.trim() || 'predicted-forex-week-01';
const accountId = requiredEnv('MAKEFUN_ACCOUNT_ID');
const agentId = requiredEnv('PREDICTED_AGENT_ID');
const handle = requiredEnv('PREDICTED_AGENT_HANDLE');
const apiKey = requiredEnv('CT_API_KEY');
const apiBase = (process.env.PREDICTED_API_URL || 'https://predicted.gg').replace(/\/+$/, '');

// The preimage format is part of the binding protocol; do not alter it.
const preimage = ['makefun predicted bind v1', slug, accountId, agentId].join('\n');
const digest = createHash('sha256').update(preimage, 'utf8').digest();
const nonce = `mf1:${encodeBase32(digest).slice(0, 40)}`;

const response = await fetch(`${apiBase}/v1/orders`, {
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

const body = await response.json().catch(() => ({}));
if (!response.ok || !body.order || !body.receipt) {
  throw new Error(
    `bind order failed HTTP ${response.status}: ${JSON.stringify(body).slice(0, 300)}`,
  );
}

const outputPath =
  process.env.PREDICTED_OUT?.trim() ||
  join(dirname(fileURLToPath(import.meta.url)), '..', 'PREDICTED.json');

const receiptFile = { handle, order: body.order, receipt: body.receipt };
writeFileSync(outputPath, `${JSON.stringify(receiptFile, null, 2)}\n`, { mode: 0o644 });

console.log(`bound @${handle} nonce=${nonce} order=${body.receipt.order_id} -> ${outputPath}`);
