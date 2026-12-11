import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sign, traceOf } from './rapyd.mjs';

test('sign() matches the Python reference from Rapyd docs', () => {
  // Vector computed with the docs' Python utilities.py algorithm (urlsafe_b64encode of the hex digest).
  const got = sign({
    method: 'POST', path: '/v1/checkout', salt: 'abc123salt99', timestamp: '1700000000',
    accessKey: 'ak_test', secretKey: 'sk_test',
    body: '{"amount":201900,"country":"CO","description":"Audífonos"}',
  });
  assert.equal(got, 'ZWQzMzA5MGNjMTA4ZDkxYzlhYzA4MzI3MGI5NzYzNThiYzNjNWI5MDYyOTMxYTBhOWE5MGEyMWE0NzYxYmM1YQ==');
});

test('traceOf() never exposes the access key or the signature', () => {
  const tr = traceOf({
    method: 'post', path: '/v1/checkout', payload: { amount: 1 }, status: 200,
    headers: { access_key: 'rak_SECRETISH123', signature: 'SIG123', salt: 's', timestamp: '1' },
    json: { status: { status: 'SUCCESS' }, data: { id: 'checkout_1', redirect_url: 'u', merchant_website: 'x' } },
  });
  const text = JSON.stringify(tr);
  assert.ok(!text.includes('SECRETISH123') && !text.includes('SIG123'));
  assert.equal(tr.request.headers.access_key, 'rak_••••');
  assert.deepEqual(tr.response.body.data, { id: 'checkout_1', redirect_url: 'u', merchant_website: 'x' }); // whole response
});

test('traceOf() masks card number and CVV', () => {
  const tr = traceOf({
    method: 'post', path: '/v1/payments', status: 200, headers: { access_key: 'rak_x' },
    payload: { payment_method: { type: 'co_visa_card', fields: { number: '4111111111111111', cvv: '123', name: 'John Doe' } } },
    json: { status: { status: 'SUCCESS' }, data: { id: 'payment_1' } },
  });
  assert.equal(tr.request.body.payment_method.fields.number, '4111 •••• •••• 1111');
  assert.equal(tr.request.body.payment_method.fields.cvv, '•••');
  assert.ok(!JSON.stringify(tr).includes('4111111111111111'));
});

import { activeCards } from './rapyd.mjs';
test('activeCards keeps only active, unrestricted card types, grouped by brand', () => {
  const m = (type, extra = {}) => ({ type, name: type, category: 'card', status: 1, is_restricted: false, image: `https://i/${type}.png`, ...extra });
  const out = activeCards([
    m('co_credit_visa_card'), m('co_debit_visa_card'), m('co_mastercard_card'),
    m('co_amex_card', { status: 0 }), m('co_diners_card', { is_restricted: true }),
    m('co_pse_bank', { category: 'bank_redirect' }),
  ]);
  assert.deepEqual(out.map((b) => b.brand), ['visa', 'mastercard']);
  assert.deepEqual(out[0].types, ['co_credit_visa_card', 'co_debit_visa_card']);
  assert.equal(out[0].image, 'https://i/co_credit_visa_card.png');
  const w = activeCards([m('co_credit_visa_card', { supported_digital_wallet_providers: ['google_pay'] }), m('co_debit_visa_card', { supported_digital_wallet_providers: ['apple_pay', 'google_pay'] })]);
  assert.deepEqual(w[0].wallets, ['google_pay', 'apple_pay']);
});

test('traceOf keeps Rapyd\'s whole response (lists included), only fingerprints removed', () => {
  const list = Array.from({ length: 94 }, (_, i) => ({ type: `co_m${i}`, fields: [], fingerprint_token: 'x' }));
  const t = traceOf({ method: 'get', path: '/v1/x', headers: { access_key: 'rak_123456' }, status: 200, json: { status: { status: 'SUCCESS' }, data: list } });
  assert.equal(t.response.body.data.length, 94);
  assert.deepEqual(t.response.body.data[0], { type: 'co_m0', fields: [] });
});
