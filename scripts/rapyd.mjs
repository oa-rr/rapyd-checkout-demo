// Signed calls to Rapyd's sandbox API, per docs.rapyd.net/en/request-signatures.html
import crypto from 'node:crypto';

export const BASE_URL = 'https://sandboxapi.rapyd.net';

// signature = base64(hex(HMAC-SHA256(secret, method+path+salt+timestamp+access+secret+body)))
export function sign({ method, path, salt, timestamp, accessKey, secretKey, body }) {
  const toSign = method.toLowerCase() + path + salt + timestamp + accessKey + secretKey + body;
  const hex = crypto.createHmac('sha256', secretKey).update(toSign, 'utf8').digest('hex');
  return Buffer.from(hex, 'utf8').toString('base64');
}

// Fields of a response worth showing in the demo's technical panel.
const SHOWN = ['id', 'status', 'redirect_url', 'page_expiration', 'amount', 'currency', 'country', 'language',
  'merchant_reference_id', 'payment_method_type_categories', 'payment_method_types_include', 'complete_payment_url', 'error_payment_url',
  'original_amount', 'currency_code', 'payment_method_type', 'captured', 'paid', 'failure_code', 'failure_message'];

// Card data is masked in traces even for public test cards: the panel shows how a PCI merchant should log.
function maskCard(payload) {
  const f = payload?.payment_method?.fields;
  if (!f?.number) return payload;
  return { ...payload, payment_method: { ...payload.payment_method, fields: { ...f, number: f.number.slice(0, 4) + ' •••• •••• ' + f.number.slice(-4), cvv: '•••' } } };
}

// Masks credentials for display: only the first 4 chars of the access key; the signature is never shown.
export function traceOf({ method, path, headers, payload, status, json }) {
  const data = json?.data;
  return {
    request: {
      method: method.toUpperCase(), url: BASE_URL + path,
      headers: { ...headers, access_key: headers.access_key.slice(0, 4) + '••••', signature: '•••• (HMAC-SHA256)' },
      body: maskCard(payload) || null,
    },
    response: {
      status,
      body: { status: json?.status, data: Array.isArray(data) ? `[${data.length} items]` : Object.fromEntries(SHOWN.filter((k) => data?.[k] !== undefined).map((k) => [k, data[k]])) },
    },
  };
}

export async function rapyd(method, path, payload, { accessKey, secretKey, onTrace }) {
  const body = payload ? JSON.stringify(payload) : '';
  const salt = crypto.randomBytes(8).toString('hex');
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers = {
    'content-type': 'application/json',
    access_key: accessKey,
    salt,
    timestamp,
    idempotency: timestamp + salt,
    signature: sign({ method, path, salt, timestamp, accessKey, secretKey, body }),
  };
  const res = await fetch(BASE_URL + path, { method: method.toUpperCase(), headers, body: body || undefined });
  const json = await res.json().catch(() => ({}));
  onTrace?.(traceOf({ method, path, headers, payload, status: res.status, json }));
  if (!res.ok || json?.status?.status !== 'SUCCESS') {
    const s = json?.status || {};
    // Only Rapyd's status fields are reported: never headers or keys.
    throw new Error(`${method.toUpperCase()} ${path} -> HTTP ${res.status} ${s.error_code || ''} ${s.response_code || ''} ${s.message || ''}`.trim());
  }
  return json.data;
}

const BRANDS = ['visa', 'mastercard', 'amex', 'diners', 'discover', 'jcb', 'elo', 'hipercard', 'cabal', 'naranja', 'maestro', 'carnet', 'cup', 'oca', 'tarjetashopping', 'argencard'];
// Card types that are active today (status 1, not restricted), grouped by brand in Rapyd's order.
export function activeCards(methods) {
  const out = new Map();
  for (const m of methods) {
    if (m.category !== 'card' || m.status !== 1 || m.is_restricted) continue;
    const brand = BRANDS.find((b) => m.type.includes(b)) || m.name.toLowerCase();
    if (!out.has(brand)) out.set(brand, { brand, name: m.name, image: m.image || null, types: [], wallets: [] });
    const b = out.get(brand);
    b.types.push(m.type);
    for (const w of m.supported_digital_wallet_providers || []) if (!b.wallets.includes(w)) b.wallets.push(w);
    if (m.is_cancelable) b.cancelable = [...(b.cancelable || []), m.type];
    for (const r of m.amount_range_per_currency || []) b.ranges = [...(b.ranges || []), { type: m.type, ...r }];
  }
  return [...out.values()];
}
