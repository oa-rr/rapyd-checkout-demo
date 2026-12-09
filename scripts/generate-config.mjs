// Creates the sandbox checkouts and writes config.json. Exits 1 on any API failure.
import { writeFile } from 'node:fs/promises';
import { rapyd } from './rapyd.mjs';

const keys = { accessKey: process.env.RAPYD_ACCESS_KEY, secretKey: process.env.RAPYD_SECRET_KEY };
const SITE_URL = process.env.SITE_URL; // e.g. https://oa-rr.github.io/rapyd-checkout-demo/
const OUT = process.argv[2] || 'config.json';

const COUNTRY = 'CO', CURRENCY = 'COP';
const ORDER = { product: 'Audífonos inalámbricos Aura', qty: 1, price: 189900, shipping: 12000 };
const AMOUNT = ORDER.qty * ORDER.price + ORDER.shipping;
// Page lives 30 days (Rapyd's max); the workflow recreates everything daily.
const PAGE_EXPIRATION = Math.floor(Date.now() / 1000) + 30 * 24 * 3600 - 3600;
const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');

if (!keys.accessKey || !keys.secretKey) {
  console.error('::error::Faltan los secretos RAPYD_ACCESS_KEY y/o RAPYD_SECRET_KEY.');
  process.exit(1);
}

function checkout(ref, filter = {}) {
  return rapyd('post', '/v1/checkout', {
    amount: AMOUNT,
    country: COUNTRY,
    currency: CURRENCY,
    language: 'es',
    description: `${ORDER.product} x${ORDER.qty} + envío`,
    merchant_reference_id: `alejos-store-${day}-${ref}`,
    page_expiration: PAGE_EXPIRATION,
    complete_payment_url: `${SITE_URL}?estado=exito`,
    error_payment_url: `${SITE_URL}?estado=error`,
    complete_checkout_url: `${SITE_URL}?estado=exito`,
    cancel_checkout_url: `${SITE_URL}?estado=cancelado`,
    ...filter,
  }, keys);
}

const CATEGORY_LABEL = { card: 'Tarjeta', bank_redirect: 'PSE y bancos', ewallet: 'Billetera (Nequi)', cash: 'Efectivo', bank_transfer: 'Transferencia' };

try {
  const methods = (await rapyd('get', `/v1/payment_methods/countries/${COUNTRY.toLowerCase()}?currency=${CURRENCY}`, null, keys))
    .filter((m) => m.status === 1 && (m.currencies || []).includes(CURRENCY));
  if (!methods.length) throw new Error(`Rapyd no devolvió medios de pago para ${COUNTRY}/${CURRENCY}`);
  console.log(`Medios ${COUNTRY}: ${methods.map((m) => `${m.type}(${m.category})`).join(', ')}`);

  // One checkout per category: Colombia's sandbox lists ~100 types (each PSE bank is its own type).
  const categories = [...new Set(methods.map((m) => m.category))];
  const groups = categories.map((cat) => {
    const ms = methods.filter((m) => m.category === cat);
    const examples = [...new Set(ms.map((m) => m.name))].slice(0, 3).join(', ');
    return { key: cat, label: CATEGORY_LABEL[cat] || cat, category: cat, image: ms[0].image, examples, filter: { payment_method_type_categories: [cat] } };
  });

  const hosted = await checkout('link');
  const all = await checkout('all');
  const perMethod = [];
  for (const g of groups) {
    try {
      const c = await checkout(g.key.slice(0, 30), g.filter);
      perMethod.push({ key: g.key, label: g.label, examples: g.examples, image: g.image, id: c.id });
    } catch (e) {
      console.log(`::warning::Se omite ${g.key}: ${e.message}`);
    }
  }
  if (!perMethod.length) throw new Error('No se pudo crear ningún checkout por medio de pago');

  const config = {
    generated_at: new Date().toISOString(),
    page_expiration: new Date(PAGE_EXPIRATION * 1000).toISOString(),
    country: COUNTRY, currency: CURRENCY, amount: AMOUNT, order: ORDER,
    hosted: { id: hosted.id, url: hosted.redirect_url },
    all: { id: all.id },
    methods: perMethod,
  };
  await writeFile(OUT, JSON.stringify(config, null, 2));
  console.log(`OK: ${OUT} con ${perMethod.length} checkouts por medio (+ link + todos).`);
} catch (e) {
  console.error(`::error::Falló la API de Rapyd: ${e.message}`);
  process.exit(1);
}
