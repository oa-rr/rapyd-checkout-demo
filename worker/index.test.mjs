import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { COUNTRIES, sign, maskBody, cardFirst, fxFields, fxExpiration, splitPse, buildStoredPayment, canSaveCard, WebhookHub } from './index.mjs';
import { sign as nodeSign } from '../scripts/rapyd.mjs';

test('Web Crypto sign() matches the Node signer (and so the docs vector)', async () => {
  const args = { method: 'post', path: '/v1/checkout', salt: 'abc123salt99', timestamp: '1700000000', accessKey: 'ak_test', secretKey: 'sk_test', body: '{"a":"Audífonos"}' };
  assert.equal(await sign(args), nodeSign(args));
});

test('maskBody hides card number and cvv', () => {
  const b = maskBody({ payment_method: { fields: { number: '4111111111111111', cvv: '123' } } });
  assert.equal(b.payment_method.fields.number, '4111 •••• •••• 1111');
  assert.equal(b.payment_method.fields.cvv, '•••');
  // A charge without CVV (network reference ID) must not show one in the trace.
  assert.equal('cvv' in maskBody({ payment_method: { fields: { number: '4111111111111111', network_reference_id: '1' } } }).payment_method.fields, false);
});

const env = { RAPYD_ACCESS_KEY: 'rak_test', RAPYD_SECRET_KEY: 'rsk_test' };
// GET required_fields answer used by every mocked card type (module-level cache in the Worker keeps the first one).
const REQ = { type: 'any', fields: [...['number', 'expiration_month', 'expiration_year', 'cvv'].map((name) => ({ name, is_required: true })),
  ...['name', 'customer_identification_type', 'customer_identification_number'].map((name) => ({ name, is_required: false }))], payment_method_options: [{ name: '3d_required' }] };
const required = (url) => url.includes('/required_fields') && new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: REQ }));
const call = (path, init = {}) => worker.fetch(new Request('https://w.example' + path, { ...init, headers: { origin: 'https://oa-rr.github.io', 'content-type': 'application/json', ...(init.headers || {}) } }), env);

test('rejects unknown countries, malformed ids and bad cards without calling Rapyd', async () => {
  globalThis.fetch = async () => { throw new Error('must not call Rapyd'); };
  assert.equal((await call('/methods?country=US')).status, 400);
  assert.equal((await call('/payments/payment_xyz/capture', { method: 'POST', body: '{}' })).status, 404);
  assert.equal((await call('/payments', { method: 'POST', body: JSON.stringify({ country: 'CO', card: { number: 'abc' } }) })).status, 400);
});

test('capture=false reaches Rapyd and the response trace never carries keys or the card', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    if (required(url)) return required(url);
    sent.push({ url, body: init.body && JSON.parse(init.body) });
    const data = url.includes('payment_methods') ? [{ type: 'co_credit_visa_card', category: 'card', status: 1 }] : { id: 'payment_' + 'a'.repeat(32), status: 'ACT', captured: false };
    return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data }));
  };
  const res = await call('/payments', { method: 'POST', body: JSON.stringify({ country: 'CO', capture: false, card: { number: '4111111111111111', expiration_month: '12', expiration_year: '30', cvv: '123', name: 'John Doe' } }) });
  const text = await res.text();
  assert.equal(res.status, 200);
  assert.equal(sent.at(-1).body.capture, false);
  assert.equal(sent.at(-1).body.amount, COUNTRIES.CO.total); // server-side amount
  assert.ok(!text.includes('rsk_test') && !text.includes('rak_test') && !text.includes('4111111111111111'));
  assert.equal(res.headers.get('access-control-allow-origin'), 'https://oa-rr.github.io');
});

test('country-specific required card fields (e.g. Peru ID) reach Rapyd; unsafe extras are rejected', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    if (required(url)) return required(url);
    sent.push({ url, body: init.body && JSON.parse(init.body) });
    const data = url.includes('payment_methods') ? [{ type: 'pe_visa_i_card', category: 'card', status: 1 }] : { id: 'payment_' + 'b'.repeat(32), status: 'CLO', captured: true };
    return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data }));
  };
  const card = { number: '4111111111111111', expiration_month: '12', expiration_year: '30', cvv: '123', name: 'John Doe' };
  const ok = await call('/payments', { method: 'POST', body: JSON.stringify({ country: 'PE', card, extra: { customer_identification_type: 'DNI', customer_identification_number: '12345678' } }) });
  assert.equal(ok.status, 200);
  assert.equal(sent.at(-1).body.payment_method.fields.customer_identification_number, '12345678');
  assert.equal(sent.at(-1).body.payment_method.fields.number, '4111111111111111');
  for (const extra of [{ number: '5555555555554444' }, { 'bad key': 'x' }, { customer_identification_type: 'x'.repeat(65) }]) {
    const res = await call('/payments', { method: 'POST', body: JSON.stringify({ country: 'PE', card, extra }) });
    assert.equal(res.status, 400, JSON.stringify(extra));
  }
});

test('3DS on/off reaches Rapyd as payment_method_options.3d_required', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    if (required(url)) return required(url);
    sent.push({ url, body: init.body && JSON.parse(init.body) });
    const data = url.includes('payment_methods') ? [{ type: 'co_credit_visa_card', category: 'card', status: 1 }] : { id: 'payment_' + 'c'.repeat(32), status: 'ACT' };
    return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data }));
  };
  const card = { number: '4111111111111111', expiration_month: '12', expiration_year: '30', cvv: '123', name: 'John Doe' };
  for (const three_ds of [true, false]) {
    await call('/payments', { method: 'POST', body: JSON.stringify({ country: 'CO', card, three_ds }) });
    assert.equal(sent.at(-1).body.payment_method_options['3d_required'], three_ds);
  }
});

test('complete payment (sandbox) derives param1/param2 from the payment category; cards are refused', async () => {
  const id = 'payment_' + 'd'.repeat(32);
  const sent = [];
  let payment;
  globalThis.fetch = async (url, init) => {
    if (required(url)) return required(url);
    sent.push({ url, method: init.method, body: init.body && JSON.parse(init.body) });
    const data = init.method === 'GET' ? payment : { id, status: 'CLO' };
    return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data }));
  };
  const cases = [
    [{ payment_method_type_category: 'bank_transfer', textual_codes: { code: 'REF123' }, original_amount: 100000 }, { param1: 'REF123', param2: '100000' }],
    [{ payment_method_type_category: 'bank_redirect' }, { param1: 'rapyd', param2: 'success' }],
    [{ payment_method_type_category: 'cash' }, {}],
  ];
  for (const [p, params] of cases) {
    payment = { id, status: 'ACT', ...p };
    const res = await call(`/payments/${id}/complete`, { method: 'POST', body: '{}' });
    assert.equal(res.status, 200);
    assert.ok(sent.at(-1).url.endsWith('/v1/payments/completePayment'));
    assert.deepEqual(sent.at(-1).body, { token: id, ...params });
  }
  payment = { id, status: 'ACT', payment_method_type_category: 'card' };
  assert.equal((await call(`/payments/${id}/complete`, { method: 'POST', body: '{}' })).status, 400);
});

import { readFileSync } from 'node:fs';
test('country totals are round, below the sandbox 3DS threshold (1000) and outside the error-simulation ranges; page matches', () => {
  const ERR = [[2000, 2009], [2020, 2029], [2080, 2089], [2120, 2129], [2180, 2189], [4000, 4009]];
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const [cc, { total }] of Object.entries(COUNTRIES)) {
    assert.ok(total < 1000, `${cc} ${total} >= 1000 forces 3DS in sandbox`);
    assert.ok(Number.isInteger(total) && total % 10 === 0 && total * 0.1 === Math.round(total * 0.1), `${cc} ${total} not round`);
    assert.ok(!ERR.some(([a, b]) => total >= a && total <= b), `${cc} ${total} in an error range`);
    assert.match(page, new RegExp(`${cc}: \\{ currency: '[A-Z]{3}', total: ${total},`), `${cc} total differs in index.html`);
  }
});

test('capture sends no body (Rapyd signs an empty body as the empty string, not "{}")', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push(init); return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: { status: 'CLO' } })); };
  await call('/payments/payment_' + 'e'.repeat(32) + '/capture', { method: 'POST', body: '{}' });
  assert.equal(sent.at(-1).body, undefined);
});

test('checkout sends capture only for card-only checkouts (Rapyd rejects APM payments when capture is set)', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: { id: 'checkout_x', redirect_url: 'https://x' } })); };
  for (const [category, has] of [[null, false], ['cash', false], ['bank_redirect', false], ['card', true]]) {
    await call('/checkout', { method: 'POST', body: JSON.stringify({ country: 'CO', lang: 'es', capture: false, category }) });
    assert.equal('capture' in sent.at(-1), has, String(category));
  }
  assert.equal(sent.at(-1).capture, false);
});

test('ewallet:once checkout (Peru list; GT because methods are cached per country) gets only the one-time Yape type (no OTP Yape, no restricted recurrence)', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('payment_methods/countries')) return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: [
      { type: 'pe_yape_dir_ewallet', category: 'ewallet', name: 'Yape', status: 1 }, { type: 'pe_yape_ewallet', category: 'ewallet', name: 'Yape', status: 1 },
      { type: 'pe_yape_rec_ewallet', category: 'ewallet', name: 'Yape recurrence', is_restricted: true, status: 1 }] }));
    if (init.body) sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: { id: /customers/.test(url) ? 'cus_x' : 'checkout_x', redirect_url: 'https://x' } }));
  };
  await call('/checkout', { method: 'POST', body: JSON.stringify({ country: 'GT', category: 'ewallet:once' }) });
  const body = sent.at(-1);
  assert.deepEqual(body.payment_method_types_include, ['pe_yape_dir_ewallet']);
  assert.equal(body.payment_method_type_categories, undefined);
});

test('one-button checkout (no category) gets a customer with the country phone and hides save-card; not CO (PSE fails with a customer)', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('payment_methods/countries')) return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: [{ type: 'pe_visa_card', category: 'card', status: 1 }] }));
    if (init.body) sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: { id: /customers/.test(url) ? 'cus_x' : 'checkout_x', redirect_url: 'https://x' } }));
  };
  await call('/checkout', { method: 'POST', body: JSON.stringify({ country: 'PE' }) });
  assert.match(sent.at(-2).url, /customers/);
  assert.match(sent.at(-2).body.phone_number, /^\+51/);
  assert.equal(sent.at(-1).body.customer, 'cus_x');
  assert.deepEqual(sent.at(-1).body.custom_elements, { hide_save_card: true });
  sent.length = 0;
  await call('/checkout', { method: 'POST', body: JSON.stringify({ country: 'PE', category: 'card' }) }); // card-only page (modal, per category)
  assert.equal(sent.at(-1).body.customer, 'cus_x');
  assert.deepEqual(sent.at(-1).body.custom_elements, { hide_save_card: true });
  sent.length = 0;
  await call('/checkout', { method: 'POST', body: JSON.stringify({ country: 'CO' }) });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.customer, undefined);
});

test('every checkout and payment creation carries the demo metadata (a string, a number and a boolean)', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    if (init.body) sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: { id: /customers/.test(url) ? 'cus_x' : 'checkout_x', redirect_url: 'https://x' } }));
  };
  await call('/checkout', { method: 'POST', body: JSON.stringify({ country: 'CO', category: 'card' }) });
  const co = sent.find((x) => x.url.endsWith('/v1/checkout'));
  assert.deepEqual(co.body.metadata, { demo_string: 'LATAM SE Store', demo_number: 42, demo_boolean: true });
  assert.equal(sent.find((x) => /customers/.test(x.url))?.body.metadata, undefined); // only checkouts and payments
});

test('checkout page language: Hebrew goes to Rapyd as he and in the return URL; an unknown one falls back to es', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: { id: 'checkout_x', redirect_url: 'https://x' } })); };
  await call('/checkout', { method: 'POST', body: JSON.stringify({ country: 'CO', lang: 'he' }) });
  assert.equal(sent.at(-1).language, 'he');
  assert.match(sent.at(-1).complete_checkout_url, /lang=he/);
  await call('/checkout', { method: 'POST', body: JSON.stringify({ country: 'CO', lang: 'xx' }) });
  assert.equal(sent.at(-1).language, 'es');
});

test('stored-card replay takes the capture, 3DS and FX chosen for it', () => {
  const first = { payment_method: 'card_' + 'a'.repeat(32), customer_token: 'cus_' + 'b'.repeat(32), amount: 500, currency_code: 'MXN' };
  const req = { payment_method_options: [{ name: '3d_required' }] };
  const plain = buildStoredPayment(first, 'unscheduled', {}, req);
  assert.equal(plain.capture, true); assert.equal(plain.amount, 500); assert.equal(plain.currency, 'MXN'); assert.equal(plain.payment_method_options, undefined);
  const auth = buildStoredPayment(first, 'customer_present', {}, req, { capture: false, threeDs: true, fx: { amount: 20, currency: 'USD', requested_currency: 'MXN', fixed_side: 'buy' } });
  assert.equal(auth.capture, false);
  assert.deepEqual(auth.payment_method_options, { '3d_required': true });
  assert.deepEqual([auth.amount, auth.currency, auth.requested_currency, auth.fixed_side], [20, 'USD', 'MXN', 'buy']);
  assert.equal(buildStoredPayment(first, 'recurring', {}, {}, { threeDs: true }).payment_method_options, undefined); // only where the type declares it

  // 3DS needs the buyer: Rapyd refuses it on merchant-initiated charges (ERROR_CREATE_PAYMENT_CUSTOMER_NOT_PRESENT, tested 9 Dec).
  assert.equal(buildStoredPayment(first, 'unscheduled', {}, req, { threeDs: true }).payment_method_options, undefined);
});

test('authorize-only direct payments prefer a card type Rapyd lets you cancel (void)', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    if (required(url)) return required(url);
    if (url.includes('payment_methods')) return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: [
      { type: 'mx_credit_visa_card', category: 'card', status: 1, is_cancelable: false },
      { type: 'mx_visa_f_card', category: 'card', status: 1, is_cancelable: true }] }));
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: { id: 'payment_' + 'f'.repeat(32), status: 'ACT' } }));
  };
  const card = { number: '4111111111111111', expiration_month: '12', expiration_year: '30', cvv: '123', name: 'John Doe' };
  await call('/payments', { method: 'POST', body: JSON.stringify({ country: 'MX', capture: false, card }) });
  assert.equal(sent.at(-1).payment_method.type, 'mx_visa_f_card');
});

test('direct card body follows required_fields: only declared fields/options, missing required ones reported', async () => {
  const { buildCardPayment, defaultCardType } = await import('./index.mjs');
  const card = { number: '4111111111111111', expiration_month: '12', expiration_year: '30', cvv: '123', name: 'John Doe' };
  const base = { type: 't', card, extra: {}, threeDs: false, capture: true, amount: 900, currency: 'ARS', urls: {} };
  // AR-like: no name field, no 3DS option -> neither is sent.
  const ar = buildCardPayment({ ...base, required: { fields: ['number', 'expiration_month', 'expiration_year', 'cvv'].map((name) => ({ name, is_required: true })), payment_method_options: [] } });
  assert.deepEqual(Object.keys(ar.payment_method.fields).sort(), ['cvv', 'expiration_month', 'expiration_year', 'number']);
  assert.equal(ar.payment_method_options, undefined);
  // BR-like: installments option is filled; 3DS sent when declared.
  const br = buildCardPayment({ ...base, required: { fields: [{ name: 'number', is_required: true }], payment_method_options: [{ name: 'installments' }, { name: '3d_required' }] } });
  assert.deepEqual(br.payment_method_options, { '3d_required': false, installments: '1' });
  // PE-like: a required extra that is absent is reported, not sent to Rapyd.
  const pe = buildCardPayment({ ...base, required: { fields: [{ name: 'number', is_required: true }, { name: 'customer_identification_number', is_required: true }] } });
  assert.deepEqual(pe.missing, ['customer_identification_number']);
  // Visa cancelable credit first.
  assert.equal(defaultCardType([{ type: 'x_debit_visa_card' }, { type: 'x_credit_visa_card' }, { type: 'x_mastercard_card', is_cancelable: true }]), 'x_credit_visa_card');
  assert.equal(defaultCardType([{ type: 'x_credit_visa_card' }, { type: 'x_visa_card', is_cancelable: true }]), 'x_visa_card');
  assert.equal(defaultCardType([{ type: 'x_visa_be_card', is_cancelable: true, is_restricted: true }, { type: 'x_visa_f_card' }]), 'x_visa_f_card');
});

test('card payment with a network reference ID: PAN without CVV, only where the type declares it', async () => {
  const { buildCardPayment } = await import('./index.mjs');
  const card = { number: '4111111111111111', expiration_month: '12', expiration_year: '30', name: 'John Doe' };
  const fields = ['number', 'expiration_month', 'expiration_year', 'cvv', 'name'].map((name) => ({ name, is_required: true }));
  const base = { type: 't', card, extra: {}, threeDs: false, capture: true, amount: 500, currency: 'MXN', urls: {}, networkReferenceId: '664231' };
  const mx = buildCardPayment({ ...base, required: { fields: [...fields, { name: 'network_reference_id', is_required: false }] } });
  assert.equal(mx.missing, undefined);
  assert.equal(mx.payment_method.fields.cvv, undefined);
  assert.equal(mx.payment_method.fields.network_reference_id, '664231');
  assert.deepEqual(Object.keys(mx.payment_method.fields).sort(), ['expiration_month', 'expiration_year', 'name', 'network_reference_id', 'number']); // as in the docs
  assert.equal(mx.payment_method_options?.is_processing_without_cvv, undefined);
  // A type that does not declare it still needs the CVV.
  assert.deepEqual(buildCardPayment({ ...base, required: { fields } }).missing, ['cvv']);
});

test('APM body follows required_fields: declared fields only, regex checked, required ones reported', async () => {
  const { buildApmPayment } = await import('./index.mjs');
  const required = { fields: [
    { name: 'customer_identification_type', is_required: true, regex: '^(CC|CE)$' },
    { name: 'customer_identification_number', is_required: true, regex: '^[0-9]{5,20}$' },
    { name: 'merchant_identification_type', is_required: false, regex: '' }] };
  const base = { type: 'co_pse_bancolombia_bank', required, amount: 900, currency: 'COP', urls: { complete_payment_url: 'x' } };
  const ok = buildApmPayment({ ...base, fields: { customer_identification_type: 'CC', customer_identification_number: '1234567', evil: 'x' } });
  assert.deepEqual(ok.payment_method, { type: 'co_pse_bancolombia_bank', fields: { customer_identification_type: 'CC', customer_identification_number: '1234567' } });
  assert.equal(ok.amount, 900);
  assert.equal(ok.capture, undefined);
  assert.deepEqual(buildApmPayment({ ...base, fields: { customer_identification_type: 'XX', customer_identification_number: '1234567' } }).invalid, ['customer_identification_type']);
  assert.deepEqual(buildApmPayment({ ...base, fields: { customer_identification_type: 'CC' } }).missing, ['customer_identification_number']);
});

test('POST /apm-payments refuses a type the country does not offer, without paying', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push(url);
    return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: [{ type: 'co_efecty_cash', category: 'cash', status: 1 }] }));
  };
  const res = await call('/apm-payments', { method: 'POST', body: JSON.stringify({ country: 'CO', type: 'co_bre_b_bank', fields: {} }) });
  assert.equal(res.status, 400);
  assert.ok(!sent.some((u) => u.endsWith('/v1/payments')));
});

test('cardFirst puts card first and keeps only the country\'s categories', () => {
  const list = [{ category: 'cash' }, { category: 'bank_redirect' }, { category: 'card' }, { category: 'cash' }];
  assert.deepEqual(cardFirst(list), ['card', 'bank_redirect', 'cash']);
  assert.deepEqual(cardFirst([{ category: 'cash' }]), ['cash']);
});

test('fxFields: off, buy (merchant price in USD) and sell (buyer price in local currency)', () => {
  const C = { currency: 'COP', total: 900 };
  assert.deepEqual(fxFields(undefined, C), { amount: 900, currency: 'COP' });
  assert.deepEqual(fxFields('buy', C), { amount: 20, currency: 'USD', requested_currency: 'COP', fixed_side: 'buy' });
  assert.deepEqual(fxFields('sell', C), { amount: 900, currency: 'COP', requested_currency: 'USD', fixed_side: 'sell' });
  assert.deepEqual(fxFields('buy', { currency: 'USD', total: 50 }), { amount: 50, currency: 'USD' }, 'no FX when the buyer already pays in USD');
  assert.deepEqual(fxFields('bogus', C), { amount: 900, currency: 'COP' });
});

test('fxExpiration: one day, clamped to the method limits', () => {
  assert.equal(fxExpiration({}, 0), 86400);
  assert.equal(fxExpiration({ maximum_expiration_seconds: 3600 }, 0), 3600);
  assert.equal(fxExpiration({ minimum_expiration_seconds: 172800, maximum_expiration_seconds: 604800 }, 0), 172800);
});

test('splitPse separates PSE banks from the other bank buttons', () => {
  const list = [{ type: 'co_pse_nequi_bank', category: 'bank_redirect' }, { type: 'co_addi_bank', category: 'bank_redirect' },
    { type: 'co_pse_x_bank', category: 'bank_redirect', is_restricted: true }, { type: 'co_efecty_cash', category: 'cash' }];
  assert.deepEqual(splitPse(list, 'pse'), ['co_pse_nequi_bank']);
  assert.deepEqual(splitPse(list, 'other'), ['co_addi_bank']);
});

test('buildStoredPayment charges the saved card from the first payment only', () => {
  const first = { payment_method: 'card_abc', customer_token: 'cus_xyz', amount: 900, currency_code: 'COP' };
  const b = buildStoredPayment(first, 'recurring', { complete_payment_url: 'u' });
  assert.equal(b.payment_method, 'card_abc');
  assert.equal(b.customer, 'cus_xyz');
  assert.equal(b.initiation_type, 'recurring');
  assert.equal(b.amount, 900);
  assert.equal(b.currency, 'COP');
  assert.equal('cvv' in b, false);
  assert.equal(buildStoredPayment({ ...first, payment_method: null }, 'recurring', {}), null);
  assert.equal(b.payment_method_options, undefined);
  assert.deepEqual(buildStoredPayment(first, 'recurring', {}, { payment_method_options: [{ name: 'installments' }] }).payment_method_options, { installments: '1' });
  assert.equal(buildStoredPayment(first, 'installments', {}), null);
});

test('canSaveCard: only card types that declare initiation_type', () => {
  assert.equal(canSaveCard({ payment_options: [{ name: 'capture' }, { name: 'initiation_type' }] }), true);
  assert.equal(canSaveCard({ payment_options: [{ name: 'capture' }] }), false);
  assert.equal(canSaveCard(undefined), false);
});

test('the response trace shows payment_method_data.network_reference_id (what the no-CVV charge reuses), never fingerprints', async () => {
  globalThis.fetch = async (url) => required(url) || new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: { id: 'payment_' + 'b'.repeat(32), status: 'CLO',
    payment_method_data: { last4: '1111', network_reference_id: '507150', fingerprint_token: 'ocfp_secret', next_action: 'not_applicable' } } }));
  const res = await call('/payments', { method: 'POST', body: JSON.stringify({ country: 'MX', card: { number: '4111111111111111', expiration_month: '12', expiration_year: '30', cvv: '123', name: 'John Doe' } }) });
  const { trace } = await res.json();
  assert.deepEqual(trace.response.body.data.payment_method_data, { last4: '1111', network_reference_id: '507150', next_action: 'not_applicable' });
});

test('the response trace carries Rapyd\'s whole response (lists and every field), only fingerprints removed', async () => {
  const list = Array.from({ length: 94 }, (_, i) => ({ type: `co_m${i}`, category: 'card', status: 1, image: 'x', fingerprint: 'fp' }));
  globalThis.fetch = async () => new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: list }));
  const res = await call('/methods?country=HN&lang=es'); // a country no other test caches
  const { trace } = await res.json();
  const data = (Array.isArray(trace) ? trace[0] : trace).response.body.data;
  assert.equal(data.length, 94);
  assert.deepEqual(data[93], { type: 'co_m93', category: 'card', status: 1, image: 'x' });
});

test('no-save card payment uses a card type that declares network_reference_id (as CO: restricted co_visa_m_card; SV here because other tests cache CO) and says the no-CVV charge applies', async () => {
  const sent = [];
  const rf = (fields) => new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: { fields: fields.map((name) => ({ name, is_required: name !== 'network_reference_id' })), payment_method_options: [], payment_options: [] } }));
  globalThis.fetch = async (url, init) => {
    if (url.includes('/sv_credit_visa_card/required_fields')) return rf(['number', 'expiration_month', 'expiration_year', 'cvv', 'name']);
    if (url.includes('/sv_visa_m_card/required_fields')) return rf(['number', 'expiration_month', 'expiration_year', 'cvv', 'name', 'network_reference_id']);
    if (url.includes('payment_methods')) return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: [
      { type: 'sv_visa_m_card', category: 'card', status: 1, is_restricted: true },
      { type: 'sv_credit_visa_card', category: 'card', status: 1, is_restricted: false, is_cancelable: true }] }));
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: { id: 'payment_' + 'c'.repeat(32), status: 'CLO', payment_method_type: 'sv_visa_m_card' } }));
  };
  const card = { number: '4111111111111111', expiration_month: '12', expiration_year: '30', cvv: '123', name: 'John Doe' };
  const res = await (await call('/payments', { method: 'POST', body: JSON.stringify({ country: 'SV', type: 'sv_credit_visa_card', card }) })).json();
  assert.equal(sent.at(-1).payment_method.type, 'sv_visa_m_card');
  assert.equal(res.pan_replay, true);
  // Saving the card keeps the type the page asked for (the PAN replay does not apply there).
  const saved = await (await call('/payments', { method: 'POST', body: JSON.stringify({ country: 'SV', type: 'sv_credit_visa_card', card, save: 'recurring' }) })).json();
  assert.equal(sent.at(-1).payment_method.type, 'sv_credit_visa_card');
  assert.equal(saved.pan_replay, undefined);
});

test('payment link via API (POST /v1/hosted/collect/payments): cart amount, kind, language, FX and return URLs', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push({ url, body: init.body && JSON.parse(init.body) });
    return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: { id: 'hp_reuse_' + 'b'.repeat(32), redirect_url: 'https://sbox.rapyd.ly/pay/abc', status: 'NEW' } }));
  };
  const res = await call('/payment-links', { method: 'POST', body: JSON.stringify({ country: 'MX', lang: 'en', kind: 'fixed' }) });
  const out = await res.json();
  assert.equal(res.status, 200);
  assert.equal(out.redirect_url, 'https://sbox.rapyd.ly/pay/abc');
  assert.match(out.id, /^hp_reuse_/);
  const b = sent.at(-1);
  assert.match(b.url, /\/v1\/hosted\/collect\/payments$/);
  assert.equal(b.body.country, 'MX');
  assert.equal(b.body.currency, COUNTRIES.MX.currency);
  assert.equal(b.body.amount, COUNTRIES.MX.total);
  assert.equal(b.body.amount_is_editable, false);
  assert.equal(b.body.language, 'en');
  assert.match(b.body.checkout.complete_payment_url, /estado=exito/);
  assert.match(b.body.checkout.error_payment_url, /estado=error/);
  // editable: cart amount, shopper may change it; open: shopper types the amount (docs: amount_is_editable true, no amount)
  await call('/payment-links', { method: 'POST', body: JSON.stringify({ country: 'MX', kind: 'editable' }) });
  assert.equal(sent.at(-1).body.amount_is_editable, true);
  assert.equal(sent.at(-1).body.amount, COUNTRIES.MX.total);
  await call('/payment-links', { method: 'POST', body: JSON.stringify({ country: 'MX', kind: 'open' }) });
  assert.equal(sent.at(-1).body.amount_is_editable, true);
  assert.equal('amount' in sent.at(-1).body, false);
  // FX sell: local amount, merchant receives USD
  await call('/payment-links', { method: 'POST', body: JSON.stringify({ country: 'MX', kind: 'fixed', fx: 'sell' }) });
  assert.equal(sent.at(-1).body.fixed_side, 'sell');
  assert.equal(sent.at(-1).body.requested_currency, 'USD');
  // unknown kind falls back to fixed
  await call('/payment-links', { method: 'POST', body: JSON.stringify({ country: 'SV', kind: 'x' }) });
  assert.equal(sent.at(-1).body.amount_is_editable, false);
});

test('currencies: active methods of a country without a currency filter, grouped by currency', async () => {
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(url);
    return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: [
      { type: 'pe_visa_card', category: 'card', status: 1, currencies: ['PEN', 'USD'] },
      { type: 'pe_yape_ewallet', category: 'ewallet', status: 1, currencies: ['PEN'] },
      { type: 'pe_old_cash', category: 'cash', status: 0, currencies: ['EUR'] },
    ] }));
  };
  const out = await (await call('/currencies?country=PE')).json();
  assert.match(urls.at(-1), /\/v1\/payment_methods\/countries\/pe$/);
  assert.deepEqual(out.currencies, { PEN: { card: 1, ewallet: 1 }, USD: { card: 1 } });
  assert.equal(out.local, 'PEN');
});

const CUS = 'cus_' + 'c'.repeat(32), CARD = 'card_' + 'd'.repeat(32), OTHER = 'card_' + 'e'.repeat(32);
test('Hosted Save Card Details Page: a customer, then POST /v1/hosted/collect/card with return URLs', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push({ url, body: init.body && JSON.parse(init.body) });
    const data = url.includes('/v1/customers') ? { id: CUS } : { id: 'hp_card_' + 'f'.repeat(32), redirect_url: 'https://sandboxhosted.rapyd.net/collect/card?token=hp_card_x', status: 'NEW' };
    return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data }));
  };
  const out = await (await call('/card-pages', { method: 'POST', body: JSON.stringify({ country: 'MX', lang: 'en' }) })).json();
  assert.equal(out.customer, CUS);
  assert.match(out.id, /^hp_card_/);
  assert.match(out.redirect_url, /^https:\/\/sandboxhosted\.rapyd\.net\//);
  const page = sent.at(-1);
  assert.match(page.url, /\/v1\/hosted\/collect\/card$/);
  assert.equal(page.body.customer, CUS);
  assert.equal(page.body.country, 'MX');
  assert.equal(page.body.language, 'en');
  assert.match(page.body.complete_url, /estado=tarjeta/);
  assert.match(page.body.cancel_url, /estado=cancelado/);
  assert.match(page.body.complete_payment_url, /estado=tarjeta/);
  assert.ok(out.customerTrace && out.trace);
});

test('saved cards of a customer: only card_ methods, and malformed ids never reach Rapyd', async () => {
  globalThis.fetch = async () => { throw new Error('must not call Rapyd'); };
  assert.equal((await call('/customers/cus_bad/cards?country=MX')).status, 404);
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(url);
    return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: [
      { id: CARD, type: 'mx_visa_card', category: 'card', last4: '1111', name: 'John Doe', expiration_month: '12', expiration_year: '30', fingerprint_token: 'secret' },
      { id: 'other_1', type: 'x', category: 'ewallet' }] }));
  };
  const out = await (await call(`/customers/${CUS}/cards?country=MX`)).json();
  assert.match(urls.at(-1), new RegExp(`/v1/customers/${CUS}/payment_methods`));
  assert.deepEqual(out.cards, [{ id: CARD, type: 'mx_visa_card', last4: '1111', name: 'John Doe', expiration_month: '12', expiration_year: '30' }]);
});

test('charge a saved card: only a card of that customer, with the cart amount and the chosen initiation', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    if (required(url)) return required(url);
    sent.push({ url, method: init.method, body: init.body && JSON.parse(init.body) });
    const data = url.includes('/payment_methods') ? [{ id: CARD, type: 'mx_visa_card', category: 'card', last4: '1111' }] : { id: 'payment_' + 'a'.repeat(32), status: 'CLO' };
    return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data }));
  };
  const bad = await call(`/customers/${CUS}/cards/${OTHER}/charge`, { method: 'POST', body: JSON.stringify({ country: 'MX', initiation_type: 'unscheduled' }) });
  assert.equal(bad.status, 400);
  assert.equal(sent.some((x) => /\/v1\/payments$/.test(x.url)), false);
  const res = await call(`/customers/${CUS}/cards/${CARD}/charge`, { method: 'POST', body: JSON.stringify({ country: 'MX', initiation_type: 'customer_present', three_ds: true }) });
  assert.equal(res.status, 200);
  const p = sent.find((x) => /\/v1\/payments$/.test(x.url)).body;
  assert.equal(p.customer, CUS);
  assert.equal(p.payment_method, CARD);
  assert.equal(p.initiation_type, 'customer_present');
  assert.equal(p.amount, COUNTRIES.MX.total);
  assert.equal(p.payment_method_options['3d_required'], true);
});

test('the protected store copy (STORE_ORIGIN) gets its own CORS origin and return URLs; unknown origins fall back to GitHub', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push(init.body && JSON.parse(init.body)); return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: { id: 'hp_reuse_1', redirect_url: 'https://sbox.rapyd.ly/pay/x' } })); };
  const store = 'https://latam-store.example.workers.dev';
  const e = { ...env, STORE_ORIGIN: store };
  const req = (origin) => worker.fetch(new Request('https://w.example/payment-links', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ country: 'MX' }) }), e);
  const res = await req(store);
  assert.equal(res.headers.get('access-control-allow-origin'), store);
  assert.equal(sent.at(-1).checkout.complete_payment_url, `${store}/?estado=exito&lang=es&country=MX`);
  const other = await req('https://evil.example');
  assert.equal(other.headers.get('access-control-allow-origin'), 'https://oa-rr.github.io');
  assert.match(sent.at(-1).checkout.complete_payment_url, /^https:\/\/oa-rr\.github\.io\/rapyd-checkout-demo\/\?/);
});

// ---- Pre-authorization, Group Payments, Subscriptions, Webhooks (10 Dec)
const ok = (data) => new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data }));
const PAY = 'payment_' + 'f'.repeat(32);
const CARD4111 = { number: '4111111111111111', expiration_month: '12', expiration_year: '30', cvv: '123', name: 'John Doe' };

test('partial capture sends the amount; an amount above the cart is refused without calling Rapyd', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push({ url, body: init.body }); return ok({ id: PAY, status: 'CLO' }); };
  await call(`/payments/${PAY}/capture`, { method: 'POST', body: JSON.stringify({ country: 'MX', amount: 300 }) });
  assert.deepEqual(JSON.parse(sent.at(-1).body), { amount: 300 });
  const n = sent.length;
  for (const amount of [0, -1, 'x', COUNTRIES.MX.total * 3]) {
    assert.equal((await call(`/payments/${PAY}/capture`, { method: 'POST', body: JSON.stringify({ country: 'MX', amount }) })).status, 400, String(amount));
  }
  assert.equal(sent.length, n);
});

test('group payment: the cart split across two cards, each a full payment object; amounts sum to the total', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    if (required(url)) return required(url);
    sent.push({ url, method: init.method, body: init.body && JSON.parse(init.body) });
    return ok(url.includes('payment_methods') ? [{ type: 'mx_visa_card', category: 'card', status: 1 }] : { id: 'gp_' + 'a'.repeat(32), status: 'ACT', payments: [] });
  };
  const res = await call('/group-payments', { method: 'POST', body: JSON.stringify({ country: 'MX', cards: [CARD4111, { ...CARD4111, number: '5555555555554444' }] }) });
  assert.equal(res.status, 200);
  const g = sent.find((x) => x.url.endsWith('/v1/payments/group_payments')).body;
  assert.equal(g.payments.length, 2);
  assert.equal(g.payments.reduce((s, p) => s + p.amount, 0), COUNTRIES.MX.total);
  assert.ok(g.payments.every((p) => p.currency === 'MXN' && /_card$/.test(p.payment_method.type) && p.capture === true));
  assert.deepEqual(g.metadata, { demo_string: 'LATAM SE Store', demo_number: 42, demo_boolean: true });
  const text = await res.text();
  assert.ok(!text.includes('4111111111111111') && !text.includes('5555555555554444'), text);
  for (const cards of [[CARD4111], [CARD4111, { number: 'x' }], Array(4).fill(CARD4111)]) {
    assert.equal((await call('/group-payments', { method: 'POST', body: JSON.stringify({ country: 'MX', cards }) })).status, 400);
  }
});

test('group payment cancel and refund hit the group endpoints', async () => {
  const sent = [];
  const GP = 'gp_' + 'b'.repeat(32);
  globalThis.fetch = async (url, init) => { sent.push({ url, method: init.method, body: init.body && JSON.parse(init.body) }); return ok({ id: GP, status: 'CAN', amount: 500 }); };
  await call(`/group-payments/${GP}/cancel`, { method: 'POST', body: '{}' });
  assert.equal(sent.at(-1).method, 'DELETE');
  assert.match(sent.at(-1).url, new RegExp(`/v1/payments/group_payments/${GP}$`));
  await call(`/group-payments/${GP}/refund`, { method: 'POST', body: JSON.stringify({ country: 'MX' }) });
  const ref = sent.at(-1);
  assert.match(ref.url, /\/v1\/refunds\/group_payments$/);
  assert.equal(ref.body.group_payment, GP);
  assert.equal(ref.body.amount, 500); // the group's own amount, read from Rapyd
});

test('hosted subscription page: product (services) → monthly plan in local currency → customer → /v1/checkout/subscriptions', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push({ url, method: init.method, body: init.body && JSON.parse(init.body) });
    if (url.endsWith('/v1/products')) return ok({ id: 'product_1' });
    if (url.endsWith('/v1/plans')) return ok({ id: 'plan_1' });
    if (url.endsWith('/v1/customers')) return ok({ id: 'cus_' + 'c'.repeat(32) });
    return ok({ id: 'hp_sub_1', redirect_url: 'https://sandboxcheckout.rapyd.net/subscription?token=hp_sub_1' });
  };
  const res = await call('/subscription-pages', { method: 'POST', body: JSON.stringify({ country: 'MX', lang: 'en' }) });
  assert.equal(res.status, 200);
  const by = (p) => sent.find((x) => x.url.endsWith(p)).body;
  assert.equal(by('/v1/products').type, 'services');
  assert.deepEqual([by('/v1/plans').currency, by('/v1/plans').amount, by('/v1/plans').interval, by('/v1/plans').product], ['MXN', COUNTRIES.MX.total, 'month', 'product_1']);
  const h = by('/v1/checkout/subscriptions');
  assert.deepEqual([h.customer, h.country, h.language, h.billing], ['cus_' + 'c'.repeat(32), 'MX', 'en', 'pay_automatically']);
  assert.deepEqual(h.subscription_items, [{ plan: 'plan_1', quantity: 1 }]);
  assert.match(h.complete_payment_url, /estado=suscripcion/);
  assert.match(h.complete_checkout_url, /estado=suscripcion/);
  const out = await res.json();
  assert.equal(out.customer, 'cus_' + 'c'.repeat(32));
  assert.equal(out.traces.length, 4);
  assert.equal((await call('/subscriptions?customer=nope')).status, 400);
});

test('subscription cancel is DELETE /v1/payments/subscriptions/{id}', async () => {
  const sent = [];
  const SUB = 'sub_' + 'f'.repeat(32);
  globalThis.fetch = async (url, init) => { sent.push({ url, method: init.method }); return ok({ id: SUB, status: 'canceled' }); };
  await call(`/subscriptions/${SUB}/cancel`, { method: 'POST', body: '{}' });
  assert.equal(sent.at(-1).method, 'DELETE');
  assert.match(sent.at(-1).url, new RegExp(`/v1/payments/subscriptions/${SUB}$`));
});

import { webhookIds } from './index.mjs';
test('webhook: a valid Rapyd signature is stored by the ids it carries; a bad one is refused; the page reads only its ids', async () => {
  const stored = [];
  const hub = { fetch: async (u, init) => {
    const url = new URL(u);
    if (url.pathname === '/add') { stored.push(JSON.parse(init.body)); return new Response('ok'); }
    const ids = url.searchParams.get('ids').split(',');
    return Response.json(stored.filter((e) => e.ids.some((i) => ids.includes(i))));
  } };
  const e = { ...env, WEBHOOKS: { idFromName: () => 'hub', get: () => hub } };
  const body = JSON.stringify({ id: 'wh_1', type: 'PAYMENT_COMPLETED', data: { id: PAY, status: 'CLO', customer_token: 'cus_' + '1'.repeat(32) }, created_at: 1 });
  const salt = 'abcdabcd', timestamp = String(Math.floor(Date.now() / 1000));
  const whUrl = 'https://w.example/webhooks/rapyd';
  const signature = await sign({ method: '', path: whUrl, salt, timestamp, accessKey: env.RAPYD_ACCESS_KEY, secretKey: env.RAPYD_SECRET_KEY, body });
  const post = (sig) => worker.fetch(new Request(whUrl, { method: 'POST', headers: { salt, timestamp, signature: sig, 'content-type': 'application/json' }, body }), e);
  assert.equal((await post('bad')).status, 401);
  assert.equal(stored.length, 0);
  assert.equal((await post(signature)).status, 200);
  assert.deepEqual(stored[0].ids.sort(), [PAY, 'cus_' + '1'.repeat(32)].sort());
  const got = await (await worker.fetch(new Request(`https://w.example/webhooks?ids=${PAY}`, { headers: { origin: 'https://oa-rr.github.io' } }), e)).json();
  assert.equal(got.events[0].type, 'PAYMENT_COMPLETED');
  assert.equal((await worker.fetch(new Request('https://w.example/webhooks?ids=', { headers: { origin: 'https://oa-rr.github.io' } }), e)).status, 400);
  assert.deepEqual(webhookIds({ data: { id: 'sub_1', payment: { id: PAY }, invoice: 'in_2', x: 'nope' } }).sort(), ['in_2', PAY, 'sub_1'].sort());
});

test('GET /webhooks/sent lists Rapyd webhooks with only type, status and attempt codes', async () => {
  const PAY = 'payment_' + 'b'.repeat(32);
  let asked;
  globalThis.fetch = async (url) => {
    asked = url;
    return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: [{ id: 'wh_1', type: 'PAYMENT_COMPLETED', status: 'ERR', created_at: 1, data: { id: PAY, customer_email: 'x@y.z' }, attempts: [{ http_status_code: '401', http_response_body: 'secret body' }] }] }));
  };
  const res = await worker.fetch(new Request('https://w.example/webhooks/sent', { headers: { origin: 'https://oa-rr.github.io' } }), { RAPYD_ACCESS_KEY: 'rak_test', RAPYD_SECRET_KEY: 'rsk_test' });
  const text = await res.text();
  assert.equal(res.status, 200);
  assert.match(asked, /\/v1\/webhooks\?limit=100&from_created_at=\d+$/);
  const w = JSON.parse(text).webhooks[0];
  assert.deepEqual([w.type, w.status, w.object[0], w.attempts[0]], ['PAYMENT_COMPLETED', 'ERR', PAY, '401']);
  assert.ok(!text.includes('x@y.z') && !text.includes('secret body') && !text.includes('rsk_test'));
});

test('group payment: each person pays the share the page sends; shares must be positive and sum to the cart', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    if (required(url)) return required(url);
    sent.push({ url, body: init.body && JSON.parse(init.body) });
    return ok(url.includes('payment_methods') ? [{ type: 'mx_visa_card', category: 'card', status: 1 }] : { id: 'gp_' + 'a'.repeat(32), status: 'ACT', payments: [] });
  };
  const cards = [{ ...CARD4111, name: 'Ana Gómez' }, { ...CARD4111, number: '5555555555554444', name: 'Luis Pérez' }];
  const T = COUNTRIES.MX.total;
  assert.equal((await call('/group-payments', { method: 'POST', body: JSON.stringify({ country: 'MX', cards, shares: [125.5, T - 125.5] }) })).status, 200);
  const g = sent.find((x) => x.url.endsWith('/v1/payments/group_payments')).body;
  assert.deepEqual(g.payments.map((p) => p.amount), [125.5, T - 125.5]);
  assert.deepEqual(g.payments.map((p) => p.payment_method.fields.name), ['Ana Gómez', 'Luis Pérez']);
  for (const shares of [[100, 100], [0, T], [-1, T + 1], [T], ['a', 'b'], [100.123, T - 100.123]]) {
    assert.equal((await call('/group-payments', { method: 'POST', body: JSON.stringify({ country: 'MX', cards, shares }) })).status, 400, JSON.stringify(shares));
  }
});

// Page regressions found by the 11 Dec browser matrix (PAGE=<file> checks another copy, e.g. the pre-fix one).
const pageSrc = () => readFileSync(process.env.PAGE || new URL('../index.html', import.meta.url), 'utf8');
test('implementation notes wrap long API paths (a DELETE path pushed the page 40 px wide at 390 px)', () => {
  assert.match(pageSrc(), /\.impl-note \{[^}]*overflow-wrap: anywhere/);
});
test('method lists set aria-pressed only on their own method buttons, never on the moved Pay button', () => {
  const calls = pageSrc().match(/querySelectorAll\([^)]*\)\.forEach\(\(y\) => y\.setAttribute\('aria-pressed'/g) || [];
  assert.ok(calls.length >= 2);
  for (const c of calls) assert.match(c, /':scope > button'/);
});
test('Hebrew: authorize-only holds (freezes) the amount on the card', () => {
  assert.match(pageSrc(), /אישור בלבד: מקפיא את הסכום בכרטיס/);
});

test('GET /fx-rate asks Rapyd GET /v1/fx_rates for the same pair, amount and fixed side the payment sends; no FX or USD countries do not call Rapyd', async () => {
  const urls = [];
  globalThis.fetch = async (url, init) => { urls.push([init.method, String(url)]); return new Response(JSON.stringify({ status: { status: 'SUCCESS' }, data: { rate: 18.2, buy_currency: 'USD', sell_currency: 'MXN' } })); };
  let r = await call('/fx-rate?country=MX&fx=buy');
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.rate.rate, 18.2);
  assert.ok(body.trace.request.url.endsWith('/v1/fx_rates?action_type=payment&buy_currency=USD&sell_currency=MXN&amount=20&fixed_side=buy'));
  await call('/fx-rate?country=MX&fx=sell');
  assert.ok(urls[1][1].endsWith(`/v1/fx_rates?action_type=payment&buy_currency=USD&sell_currency=MXN&amount=${COUNTRIES.MX.total}&fixed_side=sell`));
  assert.equal(urls[1][0], 'GET');
  globalThis.fetch = async () => { throw new Error('must not call Rapyd'); };
  assert.equal((await call('/fx-rate?country=MX')).status, 400);
  assert.equal((await call('/fx-rate?country=PA&fx=buy')).status, 400);
});

test('page: with FX on, the technical view asks /fx-rate and labels it in the four languages', () => {
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(page, /api\(`\/fx-rate\?country=\$\{state\.country\}&fx=\$\{state\.fx\}`\)/);
  assert.equal(page.match(/devFx: "[^"]*GET \/v1\/fx_rates/g)?.length, 4);
  assert.doesNotMatch(page, /se puede convertir: GET \/v1\/fx_rates/);
});

test('page: the FX rate is asked as soon as FX is picked, before any payment option', () => {
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(page, /if \(!\['sub', 'group'\]\.includes\(state\.mode\) && fxOn\(\)\) \{/);
});

test('page: the PAN-flow 3DS stays in this window (modal iframe, no new tab) and the technical view says why the demo does it and that an integrator need not', () => {
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /target = '_blank'|via === 'pan' \? 'target="_blank"'/);
  assert.match(page, /<dialog id="tds-modal"[\s\S]*?<iframe id="tds-frame"/);
  assert.match(page, /postMessage\(\{ tdsReturn: true, url: location\.href \}, location\.origin\)/);
  assert.match(page, /e\.origin === location\.origin && e\.data\?\.tdsReturn/);
  assert.equal(page.match(/devTdsFrame: '/g)?.length, 4);
});

test('page: the in-page 3DS leaves its trail in the technical view (open with its code, return message, close by the shopper, the status read with its trace)', () => {
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(page, /logEvent\('3DS: dialog\.showModal\(\) \+ iframe\.src = redirect_url', \{ redirect_url: f\.src \}, false, \{ kind: 'ui', key: 'tdsOpen', code: tdsCode\(/);
  assert.match(page, /logEvent\('message ← iframe \(complete_payment_url\)'/);
  assert.match(page, /logEvent\('3DS: dialog close \(×\)', undefined, true, \{ kind: 'ui', key: 'tdsCloseUser' \}\)/);
  assert.match(page, /state\.actions\.push\(\{ id, label: 'GET \/v1\/payments\/\{id\} \(3DS\)', trace: r\.data\.trace \}\)/);
  assert.match(page, /state\.rawCard\?\.ok \? tdsCode\(p\.payment\.redirect_url, p\.payment\.id\)/);
});

test('page: one ordered timeline keeps every request (with its trace), Toolkit event, modal, redirect and webhook, across the trip to Rapyd; texts exist in the four languages', () => {
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(page, /JSON\.parse\(sessionStorage\.getItem\('devTrail'\)\)/);
  assert.match(page, /if \(!path\.startsWith\('\/webhooks'\)\) for \(const tr of \[data\.customerTrace, \.\.\.\(data\.traces \|\| \[\]\), data\.trace, data\.invoicesTrace, data\.paymentsTrace\]/);
  assert.match(page, /function mergeHooks\(list\)[\s\S]*?events\.sort\(\(a, b\) => a\.at - b\.at\)/);
  assert.match(page, /function goRapyd\(url\) \{ logNav\(url\); location\.href = url; \}/);
  assert.doesNotMatch(page, /function resetTrail\(\) \{ events\.length = 0/);
  const src = page.slice(page.indexOf('  const TL = {'), page.indexOf('\n  };\n', page.indexOf('  const TL = {')) + 5);
  const TL = new Function(`${src}; return TL;`)();
  const shape = (L) => JSON.stringify([Object.keys(L).sort(), Object.keys(L.kinds), Object.keys(L.req), Object.keys(L.notes).sort()]);
  for (const l of ['en', 'pt', 'he']) assert.equal(shape(TL[l]), shape(TL.es), l);
  // every note key the page logs has a text
  const keys = [...page.matchAll(/kind: '[a-z]+', key: '([A-Za-z]+)'/g)].map((m) => m[1]).concat(['displayCheckout', 'displayToolkit', 'scCloseOk', 'scCloseUser', 'navBackOk', 'navBackErr', 'navBackOther']);
  for (const k of keys) assert.ok(TL.es.notes[k], k);
  // every Rapyd endpoint the worker calls has its own description
  const worker = readFileSync(new URL('./index.mjs', import.meta.url), 'utf8');
  for (const [, m, path] of worker.matchAll(/rapyd\(env, '([a-z]+)', [`']([^`'?]*)/g)) {
    const line = `${m.toUpperCase()} ${path.replace(/\$\{[^}]+\}/g, 'x')}`;
    if (line.startsWith('GET /v1/webhooks')) continue; // List Webhooks: the demo's own viewer, not in the timeline
    assert.ok(Object.keys(TL.es.req).some((re) => new RegExp(re).test(line)), line);
  }
});

test('page: the Checkout Toolkit never mounts in the hidden save-card box (Rapyd picks #rapyd-toolkit first); "Run another test" clears the timeline', () => {
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(page, /const scHost = document\.getElementById\('rapyd-toolkit'\); if \(scHost\) scHost\.id = 'rapyd-toolkit-off';\n\s*tk = new RapydCheckoutToolkit/);
  assert.match(page, /\(document\.getElementById\('rapyd-toolkit'\) \|\| document\.getElementById\('rapyd-toolkit-off'\)\)\.replaceWith\(host\)/);
});

test('page: a reload and "Run another test" start the timeline from zero; nothing in flight can save it back', () => {
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(page, /performance\.getEntriesByType\('navigation'\)\[0\]\?\.type === 'reload'\) sessionStorage\.removeItem\('devTrail'\)/);
  assert.match(page, /function saveTrail\(\) \{\n\s*if \(saveTrail\.off\) return;/);
  assert.match(page, /\$\('#restart'\)\.addEventListener\('click', \(\) => \{ saveTrail\.off = true; try \{ sessionStorage\.removeItem\('devTrail'\)/);
});

test('page: the Payment Link opens in another tab (Rapyd sends the buyer back to the link, not to the store) and the timeline says why', () => {
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(page, /<a id="plink-btn" class="btn" href="#" target="_blank" rel="noopener">/);
  assert.match(page, /key: a\.id === 'plink-btn' \? 'navPlink' : 'navPortal'/);
  assert.equal((page.match(/navPlink: '/g) || []).length, 4);
});

test('webhooks: a Payment Link payment is found by the merchant_reference_id the demo gave the link (store-link-<ms>)', () => {
  assert.ok(webhookIds({ data: { id: 'payment_abc123', merchant_reference_id: 'store-link-1797001642803' } }).includes('store-link-1797001642803'));
  assert.ok(!webhookIds({ data: { merchant_reference_id: 'store-link-1; drop' } }).length);
});

test('page: the Payment Link\'s webhooks reach the timeline: the page asks for them by the link\'s merchant_reference_id', () => {
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(page, /state\.plinkRef = r\.data\.ref;/);
  assert.match(page, /state\.sc\?\.customer, state\.plinkRef\]\.filter\(\(v\) => \/\^\(\[a-z_\]\+_\[0-9a-f\]\{20,\}\|store-link-\\d\{10,16\}\)\$\/\.test/);
});

test('page: with "save card" on, the PAN replay box stays hidden (the card is kept as a Rapyd token) instead of blaming the country', () => {
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(page, /extra, nrid: nrid \? String\(nrid\) : null, saved: !!saveType\(\), runs: \[\] \}/);
  assert.match(page, /function renderNrid\(\) \{[\s\S]{0,300}if \(raw\?\.saved\) \{ box\.hidden = true; return; \}/);
});

// Workers Free caps Durable Object SQLite at 5 M rows read a day: on 11 Dec a table scan per poll used it up and /webhooks answered 1101 (no CORS).
test('webhook store: reads and cleanup go through indexes (no full scan of the events), on real SQLite', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:'), plans = [];
  const sql = { exec: (q, ...p) => {
    if (/^\s*(SELECT|DELETE)/i.test(q)) plans.push(...db.prepare('EXPLAIN QUERY PLAN ' + q).all(...p).map((r) => `${q.slice(0, 40)} → ${r.detail}`));
    const st = db.prepare(q); const rows = /^\s*SELECT|RETURNING/i.test(q) ? st.all(...p) : (st.run(...p), []);
    return { toArray: () => rows };
  } };
  const hub = new WebhookHub({ storage: { sql } });
  const add = (ids) => hub.fetch(new Request('https://hub/add', { method: 'POST', body: JSON.stringify({ ids, type: 'T' }) }));
  for (let i = 0; i < 30; i++) await add([`payment_${i}`, 'cus_x']);
  const got = await (await hub.fetch(new Request('https://hub/list?ids=payment_3,payment_7'))).json();
  assert.equal(got.length, 2);
  db.prepare('UPDATE ev SET at = 0 WHERE seq = 1').run();
  await add(['payment_new']);
  assert.equal((await (await hub.fetch(new Request('https://hub/list?ids=payment_0'))).json()).length, 0, 'events older than a day are gone');
  const scans = plans.filter((p) => /→ SCAN (ev|evid)\b(?! USING)/.test(p));
  assert.deepEqual(scans, []);
});

test('GET /webhooks: when the store fails the page still gets a JSON answer it may read (CORS), not a bare 1101', async () => {
  const e = { ...env, WEBHOOKS: { idFromName: () => 'hub', get: () => ({ fetch: async () => { throw new Error('Exceeded allowed rows read in Durable Objects free tier.'); } }) } };
  const r = await worker.fetch(new Request(`https://w.example/webhooks?ids=${PAY}`, { headers: { origin: 'https://oa-rr.github.io' } }), e);
  assert.equal(r.status, 503);
  assert.equal(r.headers.get('access-control-allow-origin'), 'https://oa-rr.github.io');
  assert.equal((await r.json()).error, 'quota', 'the free tier\'s daily limit is named, so the page can say so');
  const e2 = { ...env, WEBHOOKS: { idFromName: () => 'hub', get: () => ({ fetch: async () => { throw new Error('boom'); } }) } };
  assert.equal((await (await worker.fetch(new Request(`https://w.example/webhooks?ids=${PAY}`, { headers: { origin: 'https://oa-rr.github.io' } }), e2)).json()).error, 'store');
});

test('page: while the webhook store is out of its free daily quota, the webhooks box says so with the local reset time (00:00 UTC), in the four languages', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /hooksQuota = r\.data\.error === 'quota'/);
  assert.match(html, /hooksQuota \? x\.hooksQuota\(/);
  assert.equal(html.match(/hooksQuota: \(h\) => `[^`]*Cloudflare[^`]*`/g)?.length, 4);
});

// 11 Dec: Rapyd's save-card page failed (card_abstraction_error_description) and the page said «El pago no se completó» with the payment explanation.
test('page: a failed save card says Rapyd did not save the card, with Rapyd\'s reason, in the four languages, and no payment explanation', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /addEventListener\('onSaveCardDetailsFailure', \(e\) => \{[^\n]*show\('err', \(\) => t\('scFailTitle'\), \(\) => ` \$\{t\('scFailWhy'\)\}/);
  for (const s of ['Rapyd no guardó la tarjeta.', 'Rapyd did not save the card.', 'A Rapyd não salvou o cartão.', 'Rapyd לא שמרה את הכרטיס.']) assert.ok(html.includes(`scFailTitle: '${s}'`), s);
  assert.equal(html.match(/scFailWhy: '/g)?.length, 4);
});
