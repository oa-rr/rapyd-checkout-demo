// Creates the sandbox checkouts and writes config.json. Exits 1 on any API failure.
import { writeFile } from 'node:fs/promises';
import { COUNTRIES, defaultCardType } from '../worker/index.mjs';
import { activeCards, rapyd } from './rapyd.mjs';

const keys = { accessKey: process.env.RAPYD_ACCESS_KEY, secretKey: process.env.RAPYD_SECRET_KEY };
const SITE_URL = process.env.SITE_URL; // e.g. https://oa-rr.github.io/rapyd-checkout-demo/
const OUT = process.argv[2] || 'config.json';

const COUNTRY = 'CO', CURRENCY = 'COP';
// Colombia total from worker COUNTRIES (below 1000 so the sandbox does not force 3DS): 90 % product (IVA included) + 10 % shipping.
const ORDER = { product: 'Audífonos inalámbricos Nova', qty: 1, price: Math.round(COUNTRIES.CO.total * 0.9), shipping: Math.round(COUNTRIES.CO.total * 0.1) };
const AMOUNT = ORDER.qty * ORDER.price + ORDER.shipping;
// Page lives 30 days (Rapyd's max); the workflow recreates everything daily.
const PAGE_EXPIRATION = Math.floor(Date.now() / 1000) + 30 * 24 * 3600 - 3600;
const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');

if (!keys.accessKey || !keys.secretKey) {
  console.error('::error::Missing the RAPYD_ACCESS_KEY and/or RAPYD_SECRET_KEY secrets.');
  process.exit(1);
}

async function checkout(ref, lang, filter = {}) {
  let trace;
  const data = await rapyd('post', '/v1/checkout', {
    amount: AMOUNT,
    country: COUNTRY,
    currency: CURRENCY,
    language: lang,
    description: `${ORDER.product} x${ORDER.qty} + envío`,
    merchant_reference_id: `store-${day}-${lang}-${ref}`,
    page_expiration: PAGE_EXPIRATION,
    complete_payment_url: `${SITE_URL}?estado=exito&lang=${lang}`,
    error_payment_url: `${SITE_URL}?estado=error&lang=${lang}`,
    complete_checkout_url: `${SITE_URL}?estado=exito&lang=${lang}`,
    cancel_checkout_url: `${SITE_URL}?estado=cancelado&lang=${lang}`,
    ...filter,
  }, { ...keys, onTrace: (tr) => { trace = tr; } });
  return { ...data, trace };
}

const LANGS = ['es', 'en', 'pt', 'he'];
let ALL_CATEGORIES = [];
const CATEGORY_LABEL = {
  es: { card: 'Tarjeta', bank_redirect: 'PSE y bancos', ewallet: 'Billetera (Nequi)', cash: 'Efectivo', bank_transfer: 'Transferencia' },
  en: { card: 'Card', bank_redirect: 'PSE and banks', ewallet: 'Wallet (Nequi)', cash: 'Cash', bank_transfer: 'Bank transfer' },
  pt: { card: 'Cartão', bank_redirect: 'PSE e bancos', ewallet: 'Carteira (Nequi)', cash: 'Dinheiro', bank_transfer: 'Transferência' },
  he: { card: 'כרטיס אשראי', bank_redirect: 'PSE ובנקים', ewallet: 'ארנק דיגיטלי (Nequi)', cash: 'מזומן', bank_transfer: 'העברה בנקאית' },
};

try {
  let methodsTrace;
  const methods = (await rapyd('get', `/v1/payment_methods/countries/${COUNTRY.toLowerCase()}?currency=${CURRENCY}`, null, { ...keys, onTrace: (tr) => { methodsTrace = tr; } }))
    .filter((m) => m.status === 1 && (m.currencies || []).includes(CURRENCY));
  if (!methods.length) throw new Error(`Rapyd no devolvió medios de pago para ${COUNTRY}/${CURRENCY}`);
  console.log(`Methods ${COUNTRY}: ${methods.map((m) => `${m.type}(${m.category})`).join(', ')}`);

  // One checkout per category: Colombia's sandbox lists ~100 types (each PSE bank is its own type).
  const ORDERED = ['card', 'bank_redirect', 'ewallet', 'cash', 'bank_transfer'];
  const categories = [...new Set(methods.map((m) => m.category))].sort((a, b) => (ORDERED.indexOf(a) + 1 || 99) - (ORDERED.indexOf(b) + 1 || 99));
  ALL_CATEGORIES = categories;
  const groups = categories.map((cat) => {
    const ms = methods.filter((m) => m.category === cat);
    const names = [...new Set(ms.map((m) => m.name))];
    return { key: cat, category: cat, image: ms[0].image, examples: names.slice(0, 3).join(', '), names, filter: { payment_method_type_categories: [cat] } };
  });

  const langs = {};
  for (const lang of LANGS) {
    const hosted = await checkout('link', lang);
    const all = await checkout('all', lang, { payment_method_type_categories: ALL_CATEGORIES });
    const methods = [];
    for (const g of groups) {
      try {
        const c = await checkout(g.key, lang, g.filter);
        methods.push({ key: g.key, label: CATEGORY_LABEL[lang][g.key] || g.key, examples: g.examples, names: g.names, image: g.image, id: c.id, trace: c.trace });
      } catch (e) {
        console.log(`::warning::Skipping ${lang}/${g.key}: ${e.message}`);
      }
    }
    if (!methods.length) throw new Error(`No se pudo crear ningún checkout por medio (${lang})`);
    langs[lang] = { hosted: { id: hosted.id, url: hosted.redirect_url, trace: hosted.trace }, all: { id: all.id, trace: all.trace }, methods };
  }

  // Direct card (merchant handles card data, PCI DSS Level 1): one real sandbox payment with Rapyd's test card.
  let direct = null;
  // co_credit_visa_card needs no installments field; other CO Visa types reject the request without it.
  const cardTypes = methods.filter((m) => m.category === 'card' && /visa/.test(m.type)).map((m) => m.type)
    .sort((a, b) => (b === 'co_credit_visa_card') - (a === 'co_credit_visa_card'));
  for (const type of cardTypes) {
    let trace;
    try {
      const pay = await rapyd('post', '/v1/payments', {
        amount: AMOUNT, currency: CURRENCY, capture: true,
        merchant_reference_id: `store-${day}-direct`,
        description: `${ORDER.product} x${ORDER.qty} + envío`,
        payment_method: { type, fields: { number: '4111111111111111', expiration_month: '12', expiration_year: '30', cvv: '123', name: 'John Doe' } },
        payment_method_options: { '3d_required': true },
        complete_payment_url: `${SITE_URL}?estado=exito`,
        error_payment_url: `${SITE_URL}?estado=error`,
      }, { ...keys, onTrace: (tr) => { trace = tr; } });
      direct = { id: pay.id, status: pay.status, redirect_url: pay.redirect_url || null, type, trace };
      break;
    } catch (e) {
      console.log(`::warning::Direct payment with ${type} failed: ${e.message}`);
    }
  }
  if (!direct) console.log('::warning::Could not create the direct card payment; the option will show as unavailable.');

  // Card brands active today per country, with the logo only when Rapyd's icon actually loads,
  // and the required fields of the card type the direct payment uses.
  const cards = {};
  for (const [cc, { currency }] of Object.entries(COUNTRIES)) {
    try {
      const list = await rapyd('get', `/v1/payment_methods/countries/${cc.toLowerCase()}?currency=${currency}`, null, keys);
      const brands = activeCards(list);
      for (const b of brands) if (b.image && !(await fetch(b.image, { method: 'HEAD' }).then((r) => r.ok).catch(() => false))) b.image = null;
      // Same type the Worker charges, so the form asks exactly that type's required fields.
      const type = defaultCardType(list.filter((m) => m.category === 'card' && m.status === 1));
      let requiredTrace;
      const req = type ? await rapyd('get', `/v1/payment_methods/${type}/required_fields`, null, { ...keys, onTrace: (tr) => { requiredTrace = tr; } }) : null;
      // Per category, up to 2 Rapyd icons that actually load (many return 403), for the per-method buttons.
      const category_logos = {};
      for (const cat of [...new Set(list.map((m) => m.category))].filter((c) => c !== 'card')) {
        const urls = [...new Set(list.filter((m) => m.category === cat && m.status === 1 && m.image).map((m) => m.image))].slice(0, 8);
        const ok = [];
        for (const u of urls) { if (ok.length === 2) break; if (await fetch(u, { method: 'HEAD' }).then((r) => r.ok).catch(() => false)) ok.push(u); }
        category_logos[cat] = ok;
      }
      cards[cc] = { brands, category_logos, required: req && {
        type,
        fields: req.fields.map(({ name, is_required, regex, instructions, description }) => ({ name, is_required, regex: regex || '', instructions: instructions || description || '' })),
        payment_method_options: (req.payment_method_options || []).map((o) => o.name),
        trace: requiredTrace,
      } };
    } catch (e) {
      console.log(`::warning::Cards for ${cc}: ${e.message}`);
    }
  }

  const config = {
    generated_at: new Date().toISOString(),
    page_expiration: new Date(PAGE_EXPIRATION * 1000).toISOString(),
    country: COUNTRY, currency: CURRENCY, amount: AMOUNT, order: ORDER,
    methods_trace: methodsTrace,
    direct,
    cards,
    langs,
  };
  await writeFile(OUT, JSON.stringify(config, null, 2));
  console.log(`OK: ${OUT}: ${LANGS.map((l) => `${l}=${langs[l].methods.length + 2}`).join(' ')} checkouts.`);
} catch (e) {
  console.error(`::error::The Rapyd API failed: ${e.message}`);
  process.exit(1);
}
