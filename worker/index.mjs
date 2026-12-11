// Sandbox-only backend for the demo: signs Rapyd calls with keys stored as Worker secrets.
// Every response carries a masked trace of the Rapyd call for the page's technical view.
const BASE_URL = 'https://sandboxapi.rapyd.net'; // sandbox only, never production
const ALLOWED_ORIGIN = 'https://oa-rr.github.io';

// Fixed server-side: the browser never chooses amounts. Totals include tax and shipping.
// Totals stay below 1000: in the sandbox any card amount >= 1000 forces 3DS, so the 3DS toggle only means
// something below it (docs: simulating-create-payment-with-3ds). Also outside the error-simulation ranges.
export const COUNTRIES = {
  AR: { currency: 'ARS', total: 900 }, BR: { currency: 'BRL', total: 100 }, CL: { currency: 'CLP', total: 900 },
  CO: { currency: 'COP', total: 900 }, MX: { currency: 'MXN', total: 500 }, PA: { currency: 'USD', total: 50 },
  PE: { currency: 'PEN', total: 100 },
  CR: { currency: 'CRC', total: 900 }, GT: { currency: 'GTQ', total: 100 }, HN: { currency: 'HNL', total: 500 }, SV: { currency: 'USD', total: 50 },
};
// Test phone of each country for the customers the demo creates (some types require one, e.g. Peru's card),
// so Rapyd's pages never prefill a foreign (+1) number.
export const PHONES = { AR: '+5491123456789', BR: '+5511987654321', CL: '+56912345678', CO: '+573001234567', MX: '+525512345678',
  PA: '+50761234567', PE: '+51987654321', CR: '+50688123456', GT: '+50251234567', HN: '+50491234567', SV: '+50371234567' };
const LANGS = ['es', 'en', 'pt', 'he'];
const CATEGORIES = ['card', 'bank_redirect', 'bank_transfer', 'ewallet', 'cash'];
// The one-button checkout lists categories in the order sent (Rapyd docs): card first, then the country's others.
// Optional FX (docs: creating-a-payment-with-fx). The merchant settles in USD.
// buy: the price is in USD and the buyer pays its equivalent in local currency; sell: the price is local and the merchant gets USD.
export const FX_USD_PRICE = 20;
export function fxFields(fx, C) {
  if (C.currency === 'USD' || !['buy', 'sell'].includes(fx)) return { amount: C.total, currency: C.currency };
  return fx === 'buy'
    ? { amount: FX_USD_PRICE, currency: 'USD', requested_currency: C.currency, fixed_side: 'buy' }
    : { amount: C.total, currency: C.currency, requested_currency: 'USD', fixed_side: 'sell' };
}
// FX on an expirable method needs an expiration (ERROR_PAYMENT_FX_INVALID_EXPIRATION): one day, within the method's limits.
export function fxExpiration(required, now = Date.now()) {
  const secs = Math.min(Math.max(86400, required?.minimum_expiration_seconds || 0), required?.maximum_expiration_seconds || 86400);
  return Math.floor(now / 1000) + secs;
}
// Countries whose sandbox card checkout accepts 3d_required (tested 9 Dec: CL, CR, GT, HN, MX, PA, SV fail with "Algo salió mal"; PE not confirmed).
export const TDS_CHECKOUT = ['AR', 'BR', 'CO'];
// One-time wallets that complete end to end without the shopper's app: Peru's pe_yape_ewallet needs an OTP from the app,
// and "Yape recurrence" is restricted on this account, so the Yape button offers only the direct type.
export const ONE_TIME_WALLETS = ['pe_yape_dir_ewallet'];
export const splitPse = (list, sub) => list.filter((x) => x.category === 'bank_redirect' && !x.is_restricted && /_pse_/.test(x.type) === (sub === 'pse')).map((x) => x.type);
// Card on file: how the saved card will be used (Rapyd recurrence_type) and the initiation_type of each later charge.
export const SAVE_TYPES = ['recurring', 'unscheduled'];
export const INITIATIONS = ['customer_present', 'unscheduled', 'recurring'];
// The later charge on a saved card, built only from Rapyd's record of the first payment (never from the browser).
// Types that declare installments need it on every charge (MISSING_PAYMENT_METHOD_REQUIRED_FIELD [INSTALLMENTS], tested 9 Dec in CO).
// Each replay can pick its own capture, 3DS and FX (fx: fxFields' output); without FX it repeats the first payment's amount.
export function buildStoredPayment(first, initiation, urls, required, { capture = true, threeDs, fx } = {}) {
  const card = first?.payment_method, customer = first?.customer_token;
  if (!/^card_/.test(card || '') || !/^cus_/.test(customer || '') || !INITIATIONS.includes(initiation)) return null;
  const opts = new Set((required?.payment_method_options || []).map((o) => o.name));
  // 3DS needs the buyer: Rapyd refuses it on merchant-initiated charges (ERROR_CREATE_PAYMENT_CUSTOMER_NOT_PRESENT, tested 9 Dec).
  const pmo = { ...(opts.has('3d_required') && typeof threeDs === 'boolean' && initiation === 'customer_present' ? { '3d_required': threeDs } : {}), ...(opts.has('installments') ? { installments: '1' } : {}) };
  return { ...(fx || { amount: first.amount, currency: first.currency_code }), customer, payment_method: card, initiation_type: initiation,
    capture, merchant_reference_id: `store-${Date.now()}`, ...urls, ...(Object.keys(pmo).length ? { payment_method_options: pmo } : {}) };
}
// The sandbox saves cards only for card types that declare initiation_type (tested 9 Dec: AR, BR, CL, CO, MX save;
// CR, GT, HN, PA, PE, SV fail with ERROR_SANDBOX_PAYMENT_METHOD_TYPE_NOT_FOUND, in the API and the checkout page).
export const canSaveCard = (required) => (required?.payment_options || []).some((o) => o.name === 'initiation_type');
export const cardFirst = (list) => CATEGORIES.filter((c) => list.some((x) => x.category === c));
// The technical view shows Rapyd's whole response; only card fingerprints stay out (they identify the card across merchants' payments).
const shownResponse = (v) => Array.isArray(v) ? v.map(shownResponse) : v && typeof v === 'object'
  ? Object.fromEntries(Object.entries(v).filter(([k]) => !/fingerprint/i.test(k)).map(([k, x]) => [k, shownResponse(x)])) : v;

export async function sign({ method, path, salt, timestamp, accessKey, secretKey, body }) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secretKey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(method.toLowerCase() + path + salt + timestamp + accessKey + secretKey + body));
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return btoa(hex);
}

export function maskBody(b) {
  if (Array.isArray(b?.payments)) return { ...b, payments: b.payments.map(maskBody) }; // group payments
  const f = b?.payment_method?.fields;
  if (!f?.number) return b;
  return { ...b, payment_method: { ...b.payment_method, fields: { ...f, number: f.number.slice(0, 4) + ' •••• •••• ' + f.number.slice(-4), ...(f.cvv ? { cvv: '•••' } : {}) } } };
}

// Sample metadata on every checkout and payment the demo creates (docs: metadata): one string, one number, one boolean.
export const DEMO_METADATA = { demo_string: 'LATAM SE Store', demo_number: 42, demo_boolean: true };
async function rapyd(env, method, path, payload) {
  if (method === 'post' && ['/v1/checkout', '/v1/payments', '/v1/payments/group_payments'].includes(path)) payload = { ...payload, metadata: DEMO_METADATA };
  const body = payload && Object.keys(payload).length ? JSON.stringify(payload) : '';
  const salt = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers = { 'content-type': 'application/json', access_key: env.RAPYD_ACCESS_KEY, salt, timestamp, idempotency: timestamp + salt,
    signature: await sign({ method, path, salt, timestamp, accessKey: env.RAPYD_ACCESS_KEY, secretKey: env.RAPYD_SECRET_KEY, body }) };
  const res = await fetch(BASE_URL + path, { method: method.toUpperCase(), headers, body: body || undefined });
  const json = await res.json().catch(() => ({}));
  const data = json?.data;
  const trace = {
    request: { method: method.toUpperCase(), url: BASE_URL + path,
      headers: { ...headers, access_key: headers.access_key.slice(0, 4) + '••••', signature: '•••• (HMAC-SHA256)' }, body: maskBody(payload) || null },
    response: { status: res.status, body: { status: json?.status, data: shownResponse(data) } },
  };
  return { ok: res.ok && json?.status?.status === 'SUCCESS', data, trace };
}

// Live from Rapyd, kept 10 minutes so a method enabled or disabled in the sandbox shows up soon.
const FRESH_MS = 10 * 60 * 1000;
const fresh = (cache, key) => { const e = cache.get(key); return e && Date.now() - e.at < FRESH_MS ? e.value : null; };
// Two tiers: this isolate's memory, then Cloudflare's cache of the data center (shared by every isolate there,
// free), so a cold isolate doesn't wait ~1 s for Rapyd. Only successful answers are kept.
async function shared(map, key, load, ok) {
  const hit = fresh(map, key);
  if (hit) return hit;
  const c = globalThis.caches?.default, url = `https://rapyd-meta.internal/${encodeURIComponent(key)}`;
  const got = c && await c.match(url).catch(() => null);
  if (got) { const value = await got.json(); map.set(key, { at: Date.now(), value }); return value; }
  const value = await load();
  if (ok(value)) {
    map.set(key, { at: Date.now(), value });
    await c?.put(url, new Response(JSON.stringify(value), { headers: { 'cache-control': `max-age=${FRESH_MS / 1000}` } })).catch(() => {});
  }
  return value;
}
const methodsCache = new Map();
const methodsFor = (env, country) => shared(methodsCache, `m:${country}`, async () => {
  const r = await rapyd(env, 'get', `/v1/payment_methods/countries/${country.toLowerCase()}?currency=${COUNTRIES[country].currency}`);
  return r.ok ? { list: r.data.filter((m) => m.status === 1), trace: r.trace } : { list: [], trace: r.trace, error: true };
}, (v) => !v.error);

const requiredCache = new Map();
const requiredFieldsFor = (env, type) => shared(requiredCache, `r:${type}`, () => rapyd(env, 'get', `/v1/payment_methods/${type}/required_fields`), (r) => r.ok);

// Same rule as scripts/generate-config.mjs, so the page form and the payment use one type:
// Visa first, cancelable (voidable) before not, credit before others.
export function defaultCardType(cards) {
  const usable = cards.filter((x) => !x.is_restricted); // same set the page lists (scripts/rapyd.mjs activeCards)
  const visa = usable.filter((x) => /visa/.test(x.type));
  return (visa.length ? visa : usable).slice().sort((a, b) => (!!b.is_cancelable - !!a.is_cancelable) || (/credit/.test(b.type) - /credit/.test(a.type)))[0]?.type;
}

export const CARD_BASE = ['number', 'expiration_month', 'expiration_year', 'cvv', 'name'];
// Builds POST /v1/payments from GET required_fields: only fields and options the type declares; missing required ones are reported.
// networkReferenceId: a later charge of a raw PAN (PCI merchant) without CVV, using the first payment's
// payment_method_data.network_reference_id (docs: creating-a-card-payment-with-a-network-reference-id), where the type declares it.
// Docs: only network_reference_id instead of cvv. Not sent: recurrence_type (documented for saving a card) and
// is_processing_without_cvv (undocumented; Rapyd rejects it, UNKNOWN_PAYMENT_METHOD_FIELD, MX/AR/BR 10 Dec).
export function buildCardPayment({ type, required, card, extra, threeDs, capture, amount, currency, customer, urls, networkReferenceId }) {
  const allowed = new Map((required.fields || []).map((f) => [f.name, f]));
  const nrid = networkReferenceId && allowed.has('network_reference_id') ? networkReferenceId : null;
  const values = { ...Object.fromEntries(CARD_BASE.map((k) => [k, card[k]])), ...extra, ...(nrid ? { cvv: undefined, network_reference_id: nrid } : {}) };
  const fields = Object.fromEntries(Object.entries(values).filter(([k, v]) => allowed.has(k) && v));
  const missing = [...allowed.values()].filter((f) => f.is_required && !fields[f.name] && !['token', 'merchant_custom_token', ...(nrid ? ['cvv'] : [])].includes(f.name)).map((f) => f.name);
  if (missing.length) return { missing };
  const opts = new Set((required.payment_method_options || []).map((o) => o.name));
  const payment_method_options = {
    ...(opts.has('3d_required') ? { '3d_required': threeDs } : {}),
    ...(opts.has('installments') ? { installments: '1' } : {}),
  };
  return {
    amount, currency, capture, merchant_reference_id: `store-${Date.now()}`,
    payment_method: { type, fields },
    ...(Object.keys(payment_method_options).length ? { payment_method_options } : {}),
    ...(customer ? { customer } : {}),
    ...urls,
  };
}

// APM payment from GET required_fields: only declared fields, each checked against Rapyd's regex. No capture (APMs only).
export function buildApmPayment({ type, required, fields, amount, currency, customer, urls }) {
  const declared = required.fields || [];
  const sent = Object.fromEntries(declared.filter((f) => typeof fields[f.name] === 'string' && fields[f.name] !== '').map((f) => [f.name, fields[f.name].slice(0, 100)]));
  const missing = declared.filter((f) => f.is_required && !sent[f.name]).map((f) => f.name);
  if (missing.length) return { missing };
  const invalid = declared.filter((f) => sent[f.name] && f.regex && !safeTest(f.regex, sent[f.name])).map((f) => f.name);
  if (invalid.length) return { invalid };
  return { amount, currency, merchant_reference_id: `store-${Date.now()}`, payment_method: { type, fields: sent }, ...(customer ? { customer } : {}), ...urls };
}
function safeTest(re, v) { try { return new RegExp(re).test(v); } catch { return true; } }

// Card fields the page may send (test cards only); the same check for every endpoint that takes a raw card.
const validCard = (c, nrid) => /^\d{12,19}$/.test(c?.number || '') && /^\d{2}$/.test(c.expiration_month || '') && /^\d{2}$/.test(c.expiration_year || '') && (nrid || /^\d{3,4}$/.test(c.cvv || ''));
const validExtra = (extra) => { const k = Object.keys(extra); return k.length <= 5 && !k.some((x) => CARD_BASE.includes(x) || !/^[a-z_]{1,40}$/.test(x) || typeof extra[x] !== 'string' || extra[x].length > 64); };
// An amount the browser may pick (partial capture): positive and at most twice the cart; Rapyd checks it against the authorization.
// Not offered: incremental authorization (is_adjustable), ERROR_NOT_CONFIGURED_FOR_ADJUSTABLE_AUTHORIZATION on this account (10 Dec).
export const cartAmount = (v, C) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n <= 2 * Math.max(C.total, FX_USD_PRICE) ? Math.round(n * 100) / 100 : null; };
// Splits the cart for a group payment: two parts (40 % / 60 %), or three, rounded to whole units, summing to the total.
export const splitTotal = (total, n) => { const a = Array.from({ length: n }, (_, i) => Math.floor(total * (n === 2 ? [0.4, 0.6] : [0.3, 0.3, 0.4])[i])); a[n - 1] = total - a.slice(0, -1).reduce((x, y) => x + y, 0); return a; };
// The Rapyd object ids a webhook carries (top level of data and one level down), so the page finds the events of its own payment.
// store-link-<ms>: the merchant_reference_id /payment-links gives a link; its payments carry it (their webhooks have no hp_reuse id).
const ID_RE = /^((payment|checkout|sub|in|gp|cus|hp_card|hp_reuse|refund|card|plan|product)_[0-9a-zA-Z]+|store-link-\d{10,16})$/;
export function webhookIds(ev) {
  const out = new Set();
  const take = (v) => { if (typeof v === 'string' && ID_RE.test(v)) out.add(v); };
  for (const v of Object.values(ev?.data || {})) { take(v); if (v && typeof v === 'object' && !Array.isArray(v)) take(v.id); }
  return [...out].slice(0, 12);
}
// Webhook store: one SQLite Durable Object (Workers Free), events kept 1 day; read only by the ids the page already knows.
// Every read goes through an index: Workers Free allows 5 M rows read a day, and a scan per poll used them up (11 Dec).
export class WebhookHub {
  constructor(ctx) {
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS ev (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, ids TEXT, body TEXT)');
    this.sql.exec('CREATE INDEX IF NOT EXISTS ev_at ON ev(at)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS evid (id TEXT, seq INTEGER)');
    this.sql.exec('CREATE INDEX IF NOT EXISTS evid_id ON evid(id, seq)');
    this.sql.exec('CREATE INDEX IF NOT EXISTS evid_seq ON evid(seq)');
  }
  async fetch(req) {
    const url = new URL(req.url), since = Date.now() - 86400000;
    if (url.pathname === '/add') {
      const e = await req.json();
      // Old events go when a new one arrives (Rapyd sends few), not on every read.
      this.sql.exec('DELETE FROM evid WHERE seq IN (SELECT seq FROM ev WHERE at < ?)', since);
      this.sql.exec('DELETE FROM ev WHERE at < ?', since);
      const seq = this.sql.exec('INSERT INTO ev (at, ids, body) VALUES (?, ?, ?) RETURNING seq', Date.now(), ',' + e.ids.join(',') + ',', JSON.stringify(e)).toArray()[0].seq;
      for (const id of e.ids) this.sql.exec('INSERT INTO evid (id, seq) VALUES (?, ?)', id, seq);
      return new Response('ok');
    }
    const ids = (url.searchParams.get('ids') || '').split(',').filter((x) => ID_RE.test(x)).slice(0, 20);
    const rows = ids.length ? this.sql.exec(`SELECT body FROM ev WHERE seq IN (SELECT seq FROM evid WHERE id IN (${ids.map(() => '?').join(',')})) AND at >= ? ORDER BY seq DESC LIMIT 50`, ...ids, since).toArray() : [];
    return Response.json(rows.map((r) => JSON.parse(r.body)).reverse());
  }
}

function json(body, status, origin) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': origin, vary: 'origin' } });
}

export default {
  async fetch(req, env) {
    // Two sites use this API: GitHub Pages and the password-protected store copy (STORE_ORIGIN, served by site/), each with its own return URLs.
    const sites = { [ALLOWED_ORIGIN]: `${ALLOWED_ORIGIN}/rapyd-checkout-demo/`, ...(env.STORE_ORIGIN ? { [env.STORE_ORIGIN]: `${env.STORE_ORIGIN}/` } : {}) };
    const reqOrigin = req.headers.get('origin');
    const origin = sites[reqOrigin] || (env.DEV_ORIGIN && reqOrigin === env.DEV_ORIGIN) ? reqOrigin : ALLOWED_ORIGIN;
    if (req.method === 'OPTIONS') return new Response(null, { headers: { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400', vary: 'origin' } });
    if (!env.RAPYD_ACCESS_KEY || !env.RAPYD_SECRET_KEY) return json({ error: 'missing_keys' }, 500, origin);
    const url = new URL(req.url);
    // Rapyd webhooks (docs: webhook-authentication): signature = BASE64(HMAC(url + salt + timestamp + access_key + secret_key + body)).
    // Server to server (no CORS); only signed events are stored, so nobody else can put events in the page's viewer.
    if (url.pathname === '/webhooks/rapyd' && req.method === 'POST') {
      const body = await req.text();
      if (!env.WEBHOOKS || body.length > 65536) return new Response('unavailable', { status: 503 });
      const h = (k) => req.headers.get(k) || '';
      const expect = await sign({ method: '', path: url.origin + url.pathname, salt: h('salt'), timestamp: h('timestamp'), accessKey: env.RAPYD_ACCESS_KEY, secretKey: env.RAPYD_SECRET_KEY, body });
      if (!h('signature') || h('signature') !== expect) return new Response('bad signature', { status: 401 });
      const ev = JSON.parse(body);
      const hub = env.WEBHOOKS.get(env.WEBHOOKS.idFromName('hub'));
      await hub.fetch('https://hub/add', { method: 'POST', body: JSON.stringify({ id: ev.id, type: ev.type, created_at: ev.created_at, received_at: Date.now(), ids: webhookIds(ev), data: ev.data }) });
      return new Response('ok');
    }
    const q = req.method === 'POST' ? await req.json().catch(() => ({})) : Object.fromEntries(url.searchParams);
    const country = String(q.country || 'CO').toUpperCase();
    const C = COUNTRIES[country];
    if (!C) return json({ error: 'bad_country' }, 400, origin);
    const lang = LANGS.includes(q.lang) ? q.lang : 'es';
    const site = sites[origin] || sites[ALLOWED_ORIGIN];
    const back = (estado) => `${site}?estado=${estado}&lang=${lang}&country=${country}`;
    const capture = q.capture !== false && q.capture !== 'false';
    let m;

    // Payment methods of a country, grouped by category (drives the per-method buttons).
    if (url.pathname === '/methods' && req.method === 'GET') {
      const r = await methodsFor(env, country);
      if (r.error) return json({ error: 'rapyd', trace: r.trace }, 502, origin);
      // Logos come from config.json (checked by GitHub Actions); Rapyd's icon host refuses requests from Workers.
      const cats = CATEGORIES.filter((c) => r.list.some((x) => x.category === c)).map((c) => ({
        category: c, names: [...new Set(r.list.filter((x) => x.category === c).map((x) => x.name))],
        types: r.list.filter((x) => x.category === c && !x.is_restricted).map((x) => ({ type: x.type, name: x.name })) }));
      return json({ country, currency: C.currency, total: C.total, categories: cats, trace: r.trace }, 200, origin);
    }

    // Currencies each active method charges in (payment method object: currencies), without the local-currency filter:
    // count of active methods per currency and category.
    if (url.pathname === '/currencies' && req.method === 'GET') {
      const r = await rapyd(env, 'get', `/v1/payment_methods/countries/${country.toLowerCase()}`);
      if (!r.ok) return json({ trace: r.trace, error: 'rapyd' }, 502, origin);
      const currencies = {};
      for (const m of r.data.filter((x) => x.status === 1)) for (const cur of m.currencies || []) {
        currencies[cur] ??= {}; currencies[cur][m.category] = (currencies[cur][m.category] || 0) + 1;
      }
      return json({ country, local: C.currency, currencies, trace: r.trace }, 200, origin);
    }

    // FX rate for the pair, amount and fixed side the payment sends (docs: get-fx-rate). buy_currency is the side the
    // merchant gets (USD), sell_currency the buyer's (local); fixed_side and amount are the payment's own.
    if (url.pathname === '/fx-rate' && req.method === 'GET') {
      const f = fxFields(q.fx, C);
      if (!f.fixed_side) return json({ error: 'no_fx' }, 400, origin);
      const r = await rapyd(env, 'get', `/v1/fx_rates?action_type=payment&buy_currency=USD&sell_currency=${C.currency}&amount=${f.amount}&fixed_side=${f.fixed_side}`);
      return json({ rate: r.ok ? r.data : null, trace: r.trace, error: r.ok ? undefined : 'rapyd' }, r.ok ? 200 : 502, origin);
    }

    // The card type the direct payment charges and its live required_fields, so the form asks exactly those.
    if (url.pathname === '/required' && req.method === 'GET') {
      const r = await methodsFor(env, country);
      if (r.error) return json({ trace: r.trace, error: 'rapyd' }, 502, origin);
      // ?type= any active type of this country (APMs); otherwise the card type the direct payment charges.
      const type = q.type ? r.list.find((x) => x.type === q.type && !x.is_restricted)?.type : defaultCardType(r.list.filter((x) => x.category === 'card'));
      if (!type) return json({ error: 'no_card_method' }, 404, origin);
      const rf = await requiredFieldsFor(env, type);
      return json({ type, required: rf.data, trace: rf.trace, error: rf.ok ? undefined : 'rapyd' }, rf.ok ? 200 : 502, origin);
    }
    // Checkout page: hosted link or Toolkit, optionally filtered to one category. capture only on card-only checkouts:
    // Rapyd rejects any non-card payment whose checkout carries capture (ERROR_CREATE_PAYMENT_CAPTURE_FOR_CARD_METHODS_ONLY).
    if (url.pathname === '/checkout' && req.method === 'POST') {
      // 'bank_redirect:pse' / 'bank_redirect:other': Colombia's PSE apart from the other bank buttons (Addi, Bancolombia…),
      // sent as payment_method_types_include (Rapyd takes it alone, without categories).
      const [catRaw, sub] = String(q.category || '').split(':');
      const category = CATEGORIES.includes(catRaw) ? catRaw : null;
      const all = category && !sub ? null : await methodsFor(env, country);
      const include = all?.error ? null : category === 'bank_redirect' && ['pse', 'other'].includes(sub) ? splitPse(all.list, sub)
        : category === 'ewallet' && sub === 'once' ? all.list.filter((x) => ONE_TIME_WALLETS.includes(x.type) && !x.is_restricted).map((x) => x.type) : null;
      const categories = category ? [category] : all.error ? null : cardFirst(all.list);
      // Card on file (docs: create-checkout-page): a customer, the saved card's purpose, and for recurring save_payment_method true
      // (Rapyd then saves it without asking); for unscheduled the page shows "Usar la tarjeta para pagos futuros".
      let save = SAVE_TYPES.includes(q.save) && !sub && (!category || category === 'card') ? q.save : null;
      if (save) {
        const ms = all || await methodsFor(env, country);
        const type = ms.error ? null : defaultCardType(ms.list.filter((x) => x.category === 'card'));
        if (!type || !canSaveCard((await requiredFieldsFor(env, type)).data)) save = null;
      }
      let customer;
      // Card, e-wallet and all-methods pages get a customer with a phone of the country, so Rapyd's phone field opens on it
      // (without one Peru showed CO +57 or AL +355). custom_elements.hide_save_card (in the create-checkout-page response
      // samples) keeps the customer from adding the "save card" box. Not Colombia's all-methods page: with a customer its PSE
      // fails ("Algo salió mal").
      const phoneCustomer = !save && (category === 'ewallet' || category === 'card' || (!category && country !== 'CO'));
      if (save || phoneCustomer) {
        const cu = await rapyd(env, 'post', '/v1/customers', { name: 'John Doe', email: 'john.doe@example.com', phone_number: PHONES[country] });
        if (!cu.ok) return json({ trace: cu.trace, error: 'rapyd' }, 502, origin);
        customer = cu.data.id;
      }
      const r = await rapyd(env, 'post', '/v1/checkout', {
        ...fxFields(q.fx, C), ...(customer && !save ? { customer, custom_elements: { hide_save_card: true } } : {}), ...(customer && save ? { customer, recurrence_type: save, ...(save === 'recurring' ? { save_payment_method: true } : {}) } : {}), country, language: lang, ...(category === 'card' ? { capture } : {}),
        // Like capture, 3d_required only on card-only checkouts: with it, Rapyd fails the cash/bank payments of a mixed page (tested 9 Dec).
        ...(category === 'card' && !sub && TDS_CHECKOUT.includes(country) && typeof q.three_ds === 'boolean' ? { payment_method_options: { '3d_required': q.three_ds } } : {}),
        merchant_reference_id: `store-${Date.now()}`, description: 'LATAM SE Store',
        page_expiration: Math.floor(Date.now() / 1000) + 24 * 3600,
        complete_payment_url: back('exito'), error_payment_url: back('error'), complete_checkout_url: back('exito'), cancel_checkout_url: back('cancelado'),
        ...(include?.length ? { payment_method_types_include: include } : categories?.length ? { payment_method_type_categories: categories } : {}),
      });
      return json({ id: r.data?.id, redirect_url: r.data?.redirect_url, trace: r.trace, error: r.ok ? undefined : 'rapyd' }, r.ok ? 200 : 502, origin);
    }

    // Payment Link by API (docs: create-payment-link): a reusable hosted link for the cart. kind: fixed amount,
    // editable (cart amount the shopper may change) or open (no amount: the shopper types it).
    if (url.pathname === '/payment-links' && req.method === 'POST') {
      const kind = ['fixed', 'editable', 'open'].includes(q.kind) ? q.kind : 'fixed';
      const ref = `store-link-${Date.now()}`;
      const { amount, ...money } = fxFields(q.fx, C);
      const r = await rapyd(env, 'post', '/v1/hosted/collect/payments', {
        ...money, ...(kind === 'open' ? {} : { amount }), amount_is_editable: kind !== 'fixed',
        country, language: lang, merchant_reference_id: ref,
        checkout: { complete_payment_url: back('exito'), error_payment_url: back('error') },
      });
      return json({ id: r.data?.id, ref, redirect_url: r.data?.redirect_url, trace: r.trace, error: r.ok ? undefined : 'rapyd' }, r.ok ? 200 : 502, origin);
    }

    // Direct APM payment (bank redirect, e-wallet, cash): the merchant's own UI, fields from required_fields.
    if (url.pathname === '/apm-payments' && req.method === 'POST') {
      const fields = q.fields && typeof q.fields === 'object' ? q.fields : {};
      if (Object.keys(fields).length > 10) return json({ error: 'bad_fields' }, 400, origin);
      const r = await methodsFor(env, country);
      if (r.error) return json({ trace: r.trace, error: 'rapyd' }, 502, origin);
      const m = r.list.find((x) => x.type === q.type && x.category !== 'card' && !x.is_restricted);
      if (!m) return json({ error: 'bad_type' }, 400, origin);
      const rf = await requiredFieldsFor(env, m.type);
      if (!rf.ok) return json({ trace: rf.trace, error: 'rapyd' }, 502, origin);
      const probe = buildApmPayment({ type: m.type, required: rf.data, fields, amount: C.total, currency: C.currency, urls: {} });
      if (probe.missing || probe.invalid) return json({ error: 'bad_fields', missing: probe.missing, invalid: probe.invalid }, 400, origin);
      let customer;
      if (rf.data.payment_options?.some((o) => o.name === 'customer' && o.is_required)) {
        const cu = await rapyd(env, 'post', '/v1/customers', { name: 'John Doe', email: fields.email || 'john.doe@example.com', phone_number: PHONES[country] });
        if (!cu.ok) return json({ trace: cu.trace, error: 'rapyd' }, 502, origin);
        customer = cu.data.id;
      }
      const { amount, currency, ...fx } = fxFields(q.fx, C);
      const body = { ...buildApmPayment({ type: m.type, required: rf.data, fields, amount, currency, customer,
        urls: { complete_payment_url: back('exito'), error_payment_url: back('error') } }), ...fx,
        ...(fx.fixed_side ? { expiration: fxExpiration(rf.data) } : {}) };
      const p = await rapyd(env, 'post', '/v1/payments', body);
      return json({ payment: p.data, trace: p.trace, error: p.ok ? undefined : 'rapyd' }, p.ok ? 200 : 502, origin);
    }

    // Direct card payment (merchant handles card data, PCI DSS Level 1). Uses exactly the card type the page shows
    // and builds the request from that type's required_fields, because each type accepts a different set.
    if (url.pathname === '/payments' && req.method === 'POST') {
      const card = q.card || {};
      // A later raw-PAN charge sends the first payment's network_reference_id instead of the CVV.
      const nrid = typeof q.network_reference_id === 'string' && /^[A-Za-z0-9*]{1,64}$/.test(q.network_reference_id) ? q.network_reference_id : null;
      if (!validCard(card, nrid)) return json({ error: 'bad_card' }, 400, origin);
      const extra = q.extra && typeof q.extra === 'object' ? q.extra : {};
      if (!validExtra(extra)) return json({ error: 'bad_fields' }, 400, origin);
      const r = await methodsFor(env, country);
      const cards = r.list.filter((x) => x.category === 'card');
      let type = cards.some((x) => x.type === q.type) ? q.type : defaultCardType(cards);
      if (!type) return json({ error: 'no_card_method' }, 502, origin);
      let rf = await requiredFieldsFor(env, type);
      if (!rf.ok) return json({ trace: rf.trace, error: 'rapyd' }, 502, origin);
      // Without saving, a PCI merchant charges the PAN again with network_reference_id: use a Visa type whose required_fields
      // declare it (types that don't reject it: UNKNOWN_PAYMENT_METHOD_FIELD). CO: only the restricted co_visa_m_card / _r_ (10 Dec).
      const declaresNrid = (d) => (d?.fields || []).some((f) => f.name === 'network_reference_id');
      if (!SAVE_TYPES.includes(q.save) && !nrid && !declaresNrid(rf.data)) {
        for (const c of cards.filter((x) => /visa/.test(x.type) && x.type !== type)) {
          const o = await requiredFieldsFor(env, c.type);
          if (o.ok && declaresNrid(o.data)) { type = c.type; rf = o; break; }
        }
      }
      const save = SAVE_TYPES.includes(q.save) && canSaveCard(rf.data) ? q.save : null;
      let customer;
      if (save || rf.data.payment_options?.some((o) => o.name === 'customer' && o.is_required)) {
        const cu = await rapyd(env, 'post', '/v1/customers', { name: card.name || 'John Doe', email: 'john.doe@example.com', phone_number: PHONES[country] });
        if (!cu.ok) return json({ trace: cu.trace, error: 'rapyd' }, 502, origin);
        customer = cu.data.id;
      }
      const { amount, currency, ...fx } = fxFields(q.fx, C);
      const built = buildCardPayment({ type, required: rf.data, card, extra, threeDs: q.three_ds === true, capture,
        amount, currency, customer, urls: { complete_payment_url: back('exito'), error_payment_url: back('error') }, networkReferenceId: nrid });
      if (nrid && !built.missing && !built.payment_method.fields.network_reference_id) return json({ error: 'no_network_reference' }, 400, origin);
      const mit = nrid && INITIATIONS.includes(q.initiation_type) && (rf.data.payment_options || []).some((o) => o.name === 'initiation_type') ? { initiation_type: q.initiation_type } : {};
      const body = built.missing ? built : { ...built, ...fx, ...mit,
        // initiation_type only where the type declares it (CR, GT, HN, PA, PE, SV fail with it: ERROR_SANDBOX_PAYMENT_METHOD_TYPE_NOT_FOUND).
        ...(save ? { save_payment_method: true,
          ...((rf.data.payment_options || []).some((o) => o.name === 'initiation_type') ? { initiation_type: 'customer_present' } : {}),
          // recurrence_type only where the card type declares it (CL, CR, GT, HN, PA, SV reject it: UNKNOWN_PAYMENT_METHOD_FIELD).
          ...((rf.data.fields || []).some((f) => f.name === 'recurrence_type') ? { payment_method: { ...built.payment_method, fields: { ...built.payment_method.fields, recurrence_type: save } } } : {}) } : {}) };
      if (body.missing) return json({ error: 'missing_fields', missing: body.missing }, 400, origin);
      const p = await rapyd(env, 'post', '/v1/payments', body);
      return json({ payment: p.data, trace: p.trace, error: p.ok ? undefined : 'rapyd',
        pan_replay: !save && declaresNrid(rf.data) ? true : undefined }, p.ok ? 200 : 502, origin);
    }

    // Sandbox only: simulate the third party completing a pending APM payment. Params depend on the category
    // (docs: complete-payment-363014); they are derived from Rapyd's own payment record, never from the browser.
    if ((m = url.pathname.match(/^\/payments\/(payment_[0-9a-f]{32})\/complete$/)) && req.method === 'POST') {
      const id = m[1];
      const p = await rapyd(env, 'get', `/v1/payments/${id}`);
      if (!p.ok) return json({ result: p.data, trace: p.trace, error: 'rapyd' }, 502, origin);
      const cat = p.data.payment_method_type_category;
      if (!['bank_redirect', 'bank_transfer', 'cash', 'ewallet'].includes(cat)) return json({ error: 'not_apm' }, 400, origin);
      const params = cat === 'bank_redirect' ? { param1: 'rapyd', param2: 'success' }
        : cat === 'bank_transfer' ? { ...(p.data.textual_codes?.code ? { param1: p.data.textual_codes.code } : {}), param2: String(p.data.original_amount ?? p.data.amount) }
        : {};
      const r = await rapyd(env, 'post', '/v1/payments/completePayment', { token: id, ...params });
      return json({ result: r.data, trace: r.trace, error: r.ok ? undefined : 'rapyd' }, r.ok ? 200 : 502, origin);
    }

    // Hosted Save Card Details Page (docs: hosted-save-card-details-page): saves cards to a new customer without a payment.
    // The same hp_card_ id also opens embedded with RapydToolkit (page_type: card_token).
    if (url.pathname === '/card-pages' && req.method === 'POST') {
      const cu = await rapyd(env, 'post', '/v1/customers', { name: 'John Doe', email: 'john.doe@example.com', phone_number: PHONES[country] });
      if (!cu.ok) return json({ trace: cu.trace, error: 'rapyd' }, 502, origin);
      const r = await rapyd(env, 'post', '/v1/hosted/collect/card', {
        country, customer: cu.data.id, language: lang,
        complete_url: back('tarjeta'), cancel_url: back('cancelado'), complete_payment_url: back('tarjeta'), error_payment_url: back('error'),
      });
      return json({ id: r.data?.id, redirect_url: r.data?.redirect_url, customer: cu.data.id, customerTrace: cu.trace, trace: r.trace,
        error: r.ok ? undefined : 'rapyd' }, r.ok ? 200 : 502, origin);
    }

    // The cards saved to a customer (List Payment Methods of Customer), without fingerprints.
    const savedCards = async (cus) => {
      const r = await rapyd(env, 'get', `/v1/customers/${cus}/payment_methods`);
      const cards = r.ok ? (r.data || []).filter((x) => /^card_/.test(x.id || '') && x.category === 'card')
        .map(({ id, type, last4, name, expiration_month, expiration_year }) => ({ id, type, last4, name, expiration_month, expiration_year })) : [];
      return { ok: r.ok, cards, trace: r.trace };
    };
    if ((m = url.pathname.match(/^\/customers\/(cus_[0-9a-f]{32})\/cards$/)) && req.method === 'GET') {
      const r = await savedCards(m[1]);
      return json({ cards: r.cards, trace: r.trace, error: r.ok ? undefined : 'rapyd' }, r.ok ? 200 : 502, origin);
    }
    // Charge a card saved on the hosted page: only a card Rapyd lists for that customer; amount from the cart (or FX).
    if ((m = url.pathname.match(/^\/customers\/(cus_[0-9a-f]{32})\/cards\/(card_[0-9a-f]{32})\/charge$/)) && req.method === 'POST') {
      const [, cus, cardId] = m;
      const list = await savedCards(cus);
      if (!list.ok) return json({ trace: list.trace, error: 'rapyd' }, 502, origin);
      const card = list.cards.find((x) => x.id === cardId);
      if (!card) return json({ error: 'no_saved_card' }, 400, origin);
      const rf = card.type ? await requiredFieldsFor(env, card.type) : {};
      const body = buildStoredPayment({ payment_method: cardId, customer_token: cus, amount: C.total, currency_code: C.currency }, q.initiation_type,
        { complete_payment_url: back('exito'), error_payment_url: back('error') }, rf.data,
        { capture, threeDs: typeof q.three_ds === 'boolean' ? q.three_ds : undefined, fx: ['buy', 'sell'].includes(q.fx) && C.currency !== 'USD' ? fxFields(q.fx, C) : null });
      if (!body) return json({ error: 'bad_initiation' }, 400, origin);
      const p = await rapyd(env, 'post', '/v1/payments', body);
      return json({ payment: p.data, trace: p.trace, error: p.ok ? undefined : 'rapyd' }, p.ok ? 200 : 502, origin);
    }

    // Card on file: charge the card the first payment saved, as the customer (CIT) or the merchant (MIT, no CVV).
    if ((m = url.pathname.match(/^\/payments\/(payment_[0-9a-f]{32})\/stored$/)) && req.method === 'POST') {
      const first = await rapyd(env, 'get', `/v1/payments/${m[1]}`);
      if (!first.ok) return json({ trace: first.trace, error: 'rapyd' }, 502, origin);
      const rf = first.data.payment_method_type ? await requiredFieldsFor(env, first.data.payment_method_type) : {};
      const body = buildStoredPayment(first.data, q.initiation_type, { complete_payment_url: back('exito'), error_payment_url: back('error') }, rf.data,
        { capture, threeDs: typeof q.three_ds === 'boolean' ? q.three_ds : undefined, fx: ['buy', 'sell'].includes(q.fx) && C.currency !== 'USD' ? fxFields(q.fx, C) : null });
      if (!body) return json({ error: 'no_saved_card' }, 400, origin);
      const p = await rapyd(env, 'post', '/v1/payments', body);
      return json({ payment: p.data, trace: p.trace, error: p.ok ? undefined : 'rapyd' }, p.ok ? 200 : 502, origin);
    }

    // Webhooks Rapyd generated for this account (List Webhooks), whether or not a URL is set in the Client Portal.
    // Only type, status and attempt codes leave the worker; never the payload or the destination's response.
    if (url.pathname === '/webhooks/sent' && req.method === 'GET') {
      const from = Number(q.from) > 0 ? Math.floor(Number(q.from)) : Math.floor(Date.now() / 1000) - 86400;
      const type = /^[A-Z_]{3,60}$/.test(q.type || '') ? `&type=${q.type}` : '';
      const r = await rapyd(env, 'get', `/v1/webhooks?limit=100&from_created_at=${from}${type}`);
      const list = Array.isArray(r.data) ? r.data : [];
      const webhooks = list.map((w) => ({ id: w.token || w.id, type: w.type, status: w.status, created_at: w.created_at,
        object: webhookIds(w).slice(0, 3), attempts: (w.attempts || []).map((a) => a.http_status_code ?? null) })).sort((a, b) => b.created_at - a.created_at);
      if (r.ok) r.trace.response.body.data = webhooks; // the same fields the page gets, not every event's payload
      return json({ webhooks, trace: r.trace, error: r.ok ? undefined : 'rapyd' }, r.ok ? 200 : 502, origin);
    }

    // Webhooks the page's own objects received (stored by POST /webhooks/rapyd).
    if (url.pathname === '/webhooks' && req.method === 'GET') {
      const ids = String(q.ids || '').split(',').filter((x) => ID_RE.test(x)).slice(0, 20);
      if (!ids.length) return json({ error: 'bad_ids' }, 400, origin);
      if (!env.WEBHOOKS) return json({ events: [], error: 'no_store' }, 200, origin);
      // A failing store (e.g. the free tier's daily limit) still answers with CORS, so the page reads the error instead of a blocked request.
      try {
        const r = await env.WEBHOOKS.get(env.WEBHOOKS.idFromName('hub')).fetch(`https://hub/list?ids=${ids.join(',')}`);
        if (!r.ok) throw new Error(`hub ${r.status}`);
        return json({ events: await r.json() }, 200, origin);
      } catch (err) { return json({ events: [], error: /free tier/i.test(String(err?.message)) ? 'quota' : 'store' }, 503, origin); }
    }

    // Group Payments (docs: group-payments): one purchase paid by several cards; each element is a full payment object.
    if (url.pathname === '/group-payments' && req.method === 'POST') {
      const cards = Array.isArray(q.cards) ? q.cards : [];
      const extra = q.extra && typeof q.extra === 'object' ? q.extra : {};
      if (cards.length < 2 || cards.length > 3 || !cards.every((c) => validCard(c)) || !validExtra(extra)) return json({ error: 'bad_card' }, 400, origin);
      const r = await methodsFor(env, country);
      const type = defaultCardType(r.list.filter((x) => x.category === 'card'));
      if (!type) return json({ error: 'no_card_method' }, 502, origin);
      const rf = await requiredFieldsFor(env, type);
      if (!rf.ok) return json({ trace: rf.trace, error: 'rapyd' }, 502, origin);
      const urls = { complete_payment_url: back('exito'), error_payment_url: back('error') };
      // Optional shares chosen on the page (who pays how much); they must cover the cart exactly, in cents.
      const cents = (v) => Math.round(v * 100);
      const shares = q.shares === undefined ? null : Array.isArray(q.shares) && q.shares.length === cards.length
        && q.shares.every((v) => typeof v === 'number' && v > 0 && Math.abs(cents(v) - v * 100) < 1e-6)
        && q.shares.reduce((a, v) => a + cents(v), 0) === cents(C.total) ? q.shares : false;
      if (shares === false) return json({ error: 'bad_shares' }, 400, origin);
      const parts = shares || splitTotal(C.total, cards.length);
      const payments = [];
      const needsCustomer = rf.data.payment_options?.some((o) => o.name === 'customer' && o.is_required);
      for (const [i, card] of cards.entries()) {
        let customer;
        if (needsCustomer) {
          const cu = await rapyd(env, 'post', '/v1/customers', { name: card.name || 'John Doe', email: /^[^@\s]{1,40}@[^@\s]{1,40}\.[a-z]{2,10}$/i.test(q.emails?.[i] || '') ? q.emails[i] : 'john.doe@example.com', phone_number: PHONES[country] });
          if (!cu.ok) return json({ trace: cu.trace, error: 'rapyd' }, 502, origin);
          customer = cu.data.id;
        }
        const built = buildCardPayment({ type, required: rf.data, card, extra, threeDs: false, capture: true, amount: parts[i], currency: C.currency, customer, urls });
        if (built.missing) return json({ error: 'missing_fields', missing: built.missing }, 400, origin);
        payments.push({ ...built, merchant_reference_id: `store-gp-${Date.now()}-${i + 1}` });
      }
      const g = await rapyd(env, 'post', '/v1/payments/group_payments', { merchant_reference_id: `store-gp-${Date.now()}`, description: 'LATAM SE Store', payments });
      return json({ group: g.data, trace: g.trace, error: g.ok ? undefined : 'rapyd' }, g.ok ? 200 : 502, origin);
    }
    if ((m = url.pathname.match(/^\/group-payments\/(gp_[0-9a-f]{32})(\/cancel|\/refund)?$/))) {
      const [, id, op] = m;
      if (!op && req.method === 'GET') {
        const r = await rapyd(env, 'get', `/v1/payments/group_payments/${id}`);
        return json({ group: r.data, trace: r.trace, error: r.ok ? undefined : 'rapyd' }, r.ok ? 200 : 502, origin);
      }
      if (op === '/cancel' && req.method === 'POST') {
        const r = await rapyd(env, 'delete', `/v1/payments/group_payments/${id}`);
        return json({ group: r.data, trace: r.trace, error: r.ok ? undefined : 'rapyd' }, r.ok ? 200 : 502, origin);
      }
      if (op === '/refund' && req.method === 'POST') {
        // The whole group, at the amount Rapyd recorded for it (never an amount from the browser).
        const cur = await rapyd(env, 'get', `/v1/payments/group_payments/${id}`);
        if (!cur.ok) return json({ trace: cur.trace, error: 'rapyd' }, 502, origin);
        const r = await rapyd(env, 'post', '/v1/refunds/group_payments', { group_payment: id, amount: cur.data.amount });
        return json({ group: r.data, trace: r.trace, error: r.ok ? undefined : 'rapyd' }, r.ok ? 200 : 502, origin);
      }
    }

    // Subscriptions (Rapyd Billing, docs: subscriptions): product (services) → monthly plan at the cart price → customer →
    // Rapyd's hosted subscription page, which collects the card (with 3DS) and bills each cycle automatically.
    // Not by API: POST /v1/payments/subscriptions with a card creates the subscription, but its first invoice stays open and
    // Pay Invoice answers ERROR_PAY_INVOICE (sandbox, 10 Dec: MX, AR, BR, CL, CO; also with a card saved after 3DS).
    const billingSetup = async (traces) => {
      const pr = await rapyd(env, 'post', '/v1/products', { name: 'LATAM SE Store – monthly plan', type: 'services' });
      traces.push(pr.trace);
      if (!pr.ok) return null;
      const pl = await rapyd(env, 'post', '/v1/plans', { product: pr.data.id, currency: C.currency, amount: C.total, interval: 'month', interval_count: 1, nickname: `LATAM SE Store ${country}` });
      traces.push(pl.trace);
      return pl.ok ? pl.data.id : null;
    };
    // Hosted subscription page (docs: create-subscription-by-hosted-page): Rapyd's page collects the card.
    if (url.pathname === '/subscription-pages' && req.method === 'POST') {
      const traces = [];
      const plan = await billingSetup(traces);
      if (!plan) return json({ traces, error: 'rapyd' }, 502, origin);
      const cu = await rapyd(env, 'post', '/v1/customers', { name: 'John Doe', email: 'john.doe@example.com', phone_number: PHONES[country] });
      traces.push(cu.trace);
      if (!cu.ok) return json({ traces, error: 'rapyd' }, 502, origin);
      const h = await rapyd(env, 'post', '/v1/checkout/subscriptions', { customer: cu.data.id, country, language: lang, billing: 'pay_automatically',
        subscription_items: [{ plan, quantity: 1 }], complete_payment_url: back('suscripcion'), error_payment_url: back('error'),
        // "Finish" and "Back" on Rapyd's page; without them it goes to the merchant website set in the portal (rapyd.net here).
        complete_checkout_url: back('suscripcion'), cancel_checkout_url: back('suscripcion'),
        page_expiration: Math.floor(Date.now() / 1000) + 24 * 3600 });
      traces.push(h.trace);
      return json({ id: h.data?.id, redirect_url: h.data?.redirect_url, customer: cu.data.id, traces, error: h.ok ? undefined : 'rapyd' }, h.ok ? 200 : 502, origin);
    }
    // The hosted subscription page returns without ids: the page asks for the customer's subscriptions (List Subscriptions).
    if (url.pathname === '/subscriptions' && req.method === 'GET') {
      if (!/^cus_[0-9a-f]{32}$/.test(q.customer || '')) return json({ error: 'bad_customer' }, 400, origin);
      const r = await rapyd(env, 'get', `/v1/payments/subscriptions?customer=${q.customer}&limit=5`);
      return json({ subscriptions: r.ok ? (r.data || []).map(({ id, status }) => ({ id, status })) : [], trace: r.trace, error: r.ok ? undefined : 'rapyd' }, r.ok ? 200 : 502, origin);
    }
    if ((m = url.pathname.match(/^\/subscriptions\/(sub_[0-9a-f]{32})(\/cancel)?$/))) {
      const [, id, cancel] = m;
      if (cancel && req.method === 'POST') {
        const r = await rapyd(env, 'delete', `/v1/payments/subscriptions/${id}`);
        return json({ subscription: r.data, trace: r.trace, error: r.ok ? undefined : 'rapyd' }, r.ok ? 200 : 502, origin);
      }
      if (!cancel && req.method === 'GET') {
        // The subscription, its invoices and the payments Rapyd made for them (List Invoices, List Payments by customer).
        const r = await rapyd(env, 'get', `/v1/payments/subscriptions/${id}`);
        if (!r.ok) return json({ trace: r.trace, error: 'rapyd' }, 502, origin);
        const inv = await rapyd(env, 'get', `/v1/invoices?subscription=${id}&limit=10`);
        const pays = r.data.customer_token ? await rapyd(env, 'get', `/v1/payments?customer=${r.data.customer_token}&limit=10`) : null;
        const pick = (x, keys) => Object.fromEntries(keys.filter((k) => x[k] !== undefined).map((k) => [k, x[k]]));
        return json({ subscription: r.data, trace: r.trace,
          invoices: inv.ok ? (inv.data || []).map((x) => pick(x, ['id', 'status', 'total', 'amount_due', 'amount_paid', 'currency', 'payment', 'attempt_count', 'period_start', 'period_end', 'created_at', 'paid_at'])) : [], invoicesTrace: inv.trace,
          payments: pays?.ok ? (pays.data || []).map((x) => pick(x, ['id', 'status', 'amount', 'currency_code', 'created_at', 'failure_code', 'failure_message', 'invoice', 'subscription'])) : [], paymentsTrace: pays?.trace }, 200, origin);
      }
    }

    // Capture (all, or part of it with pre-authorization permissions: docs capture-payment), void, refund and status of a payment.
    if ((m = url.pathname.match(/^\/payments\/(payment_[0-9a-f]{32})\/(capture|cancel|refund)$/)) && req.method === 'POST') {
      const [, id, action] = m;
      const part = action === 'capture' && q.amount !== undefined ? cartAmount(q.amount, C) : undefined;
      if (part === null) return json({ error: 'bad_amount' }, 400, origin);
      const r = action === 'capture' ? await rapyd(env, 'post', `/v1/payments/${id}/capture`, part ? { amount: part } : {})
        : action === 'cancel' ? await rapyd(env, 'delete', `/v1/payments/${id}`)
        : await rapyd(env, 'post', '/v1/refunds', { payment: id, reason: 'Demo refund' });
      return json({ result: r.data, trace: r.trace, error: r.ok ? undefined : 'rapyd' }, r.ok ? 200 : 502, origin);
    }
    // Hosted checkout return: Rapyd's return URL carries no id, so the page asks for the checkout and its payment.
    if ((m = url.pathname.match(/^\/checkouts\/(checkout_[0-9a-f]{32})$/)) && req.method === 'GET') {
      const r = await rapyd(env, 'get', `/v1/checkout/${m[1]}`);
      return json({ payment: r.ok ? r.data.payment || null : null, trace: r.trace, error: r.ok ? undefined : 'rapyd' }, r.ok ? 200 : 502, origin);
    }
    if ((m = url.pathname.match(/^\/payments\/(payment_[0-9a-f]{32})$/)) && req.method === 'GET') {
      const r = await rapyd(env, 'get', `/v1/payments/${m[1]}`);
      return json({ payment: r.data, trace: r.trace, error: r.ok ? undefined : 'rapyd' }, r.ok ? 200 : 502, origin);
    }
    return json({ error: 'not_found' }, 404, origin);
  },
};
