// End-to-end matrix against the published demo and Rapyd's sandbox: every payment flow in every country, in one browser.
// Checks what a person sees (final status text, no wrong page name, no overflow), the technical view's timeline (the
// expected entries, each with its description) and JavaScript errors of the demo (Rapyd's and Google's own are listed apart).
// Usage: node scripts/e2e-matrix.mjs <chromium|firefox|webkit> [flows,comma] [countries,comma] > results.jsonl
// Needs Playwright (PLAYWRIGHT path) with its browsers. Runs one case at a time: the sandbox fails under parallel load.
const PW = process.env.PLAYWRIGHT || 'playwright';
const { chromium, firefox, webkit } = await import(PW);
const BASE = process.env.BASE || 'https://oa-rr.github.io/rapyd-checkout-demo/';
const [, , browserName = 'chromium', flowArg, countryArg] = process.argv;
const COUNTRIES = (countryArg || 'AR,BR,CL,CO,MX,PA,PE,CR,GT,HN,SV').split(',');
const SAVE = ['AR', 'BR', 'CL', 'CO', 'MX'];        // the sandbox saves and charges cards here (tested 9-10 Dec)
const PAN = ['AR', 'BR', 'CO', 'MX', 'PE'];         // card types that declare network_reference_id
const NO_APM = ['AR', 'HN', 'PA'];                  // no local-method categories offered
const WALLETS = ['CL', 'MX', 'PE'];
const USD = ['PA', 'SV'];
const FLOWS = (flowArg || 'static,direct,auth,pan,stored,fx,per,one,link,plink,apm,savecard,group,sub,wallets').split(',');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CARD = { number: '4111111111111111', exp: '12/30', cvv: '123', name: 'John Doe' };

const engine = { chromium, firefox, webkit }[browserName];
const browser = await engine.launch();

function out(rec) { process.stdout.write(JSON.stringify({ browser: browserName, ...rec }) + '\n'); }

async function newPage(width = 1440) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, locale: 'es-CO' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  const errs = [], ext = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text().slice(0, 200), url = m.location()?.url || '';
    (/rapyd\.(net|ly)|google|gstatic|fullstory|\(Report-Only policy\)/.test(url + t) ? ext : errs).push(t);
  });
  return { ctx, page, errs, ext };
}
const open = (page, c, lang = 'es') => page.goto(`${BASE}?country=${c}&lang=${lang}`, { waitUntil: 'load' }).then(() => sleep(1500));
const pick = (page, mode) => page.locator(`input[name="pay"][value="${mode}"]`).evaluate((e) => e.closest('label').click()).then(() => sleep(2500));
const msg = (page) => page.locator('#msg').innerText().then((t) => t.replace(/\s+/g, ' ').trim()).catch(() => '');
async function waitMsg(page, re, ms = 40000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const m = await msg(page); if (re.test(m)) return m; await sleep(1000); }
  return msg(page);
}

// Card form in a Rapyd page or frame (Toolkit, hosted page, save-card page), plus the extra fields some countries ask.
async function fillCard(f) {
  await f.locator('[data-testid="cardNumber-input"]').fill(CARD.number);
  await f.locator('[data-testid="expdate-input"]').fill(CARD.exp);
  await f.locator('[data-testid="cvv-input"]').fill(CARD.cvv);
  const holder = f.locator('[data-testid="cardholder-input"]');
  if (await holder.count()) await holder.fill(CARD.name);
}
async function fillExtras(f, page) {
  const set = async (sel, v) => { const l = f.locator(sel); if (await l.count() && await l.first().isVisible() && !(await l.first().inputValue())) await l.first().fill(v); };
  await set('[data-testid="fields.customer_identification_number-input"]', '12345678');
  await set('[data-testid="customer.name-input"]', 'John Doe');
  await set('[data-testid="customer.email-input"]', 'john.doe@example.com');
  await set('[data-testid="customer.phone_number.number-input"]', '987654321');
  // ID type is a react-select list: pick its first option
  if (await f.locator('[data-testid="fields.customer_identification_number-input"]').count() && await f.locator('input.dropdown__input').count()) {
    await f.locator('input.dropdown__input').first().click(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  }
}
async function submitIn(f) {
  const b = f.locator('[data-testid="place_order_button"], [data-testid="button"]').first();
  await b.click();
}
async function threeDs(f) { await f.locator('input').first().fill('123456'); await f.getByRole('button', { name: 'Continue' }).click(); }

// Drives Rapyd's pages in this tab until it sends the buyer back to the demo (?estado=), or, with stopAtThanks, until
// Rapyd shows its success page (a Payment Link never sends the buyer back). Retries Rapyd's own transient failures:
// a blank page (its scripts served with the wrong MIME type) and "Algo salió mal" (seen 11 Dec).
async function payOnRapyd(page, stopAtThanks = false) {
  for (let step = 0; step < 14; step++) {
    await sleep(3000);
    const url = page.url();
    if (url.startsWith(BASE) && /estado=/.test(url)) return url;
    const text = await page.locator('body').innerText().catch(() => '');
    const finish = page.locator('[data-testid="finish_button"]');
    if (/thank-you/.test(url) || await finish.count()) { if (stopAtThanks) return 'thanks'; await finish.click().catch(() => {}); continue; }
    if (/3ds-payment/.test(url)) { await threeDs(page).catch(() => {}); continue; }
    if (!text.trim()) { await page.reload().catch(() => {}); continue; }
    if (/Algo salió mal/.test(text)) { await page.getByRole('button', { name: 'Cerrar' }).click().catch(() => {}); await sleep(800); }
    const cont = page.getByRole('button', { name: /Continuar con el pago/ });
    if (await cont.count()) { await cont.click(); continue; }
    const num = page.locator('[data-testid="cardNumber-input"]');
    if (!(await num.count()) || !(await num.isVisible())) { await page.getByText('Tarjetas', { exact: true }).click().catch(() => {}); await sleep(1500); }
    if (await num.count()) {
      if (!(await num.inputValue())) await fillCard(page);
      await fillExtras(page, page).catch(() => {});
      await page.locator('[data-testid="place_order_button"], [data-testid="subscription_submit_button"]').first().click().catch(() => {});
    }
  }
  return page.url();
}
// The newest live frame: the page may mount the Toolkit twice (warm-up, then the click), detaching the first one.
const toolkitFrame = (page, re = /sandboxcheckout\.rapyd\.net\/\?token=/) => page.frames().filter((x) => re.test(x.url()) && !x.isDetached()).at(-1);
async function waitFrame(page, re, ms = 25000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const f = toolkitFrame(page, re); if (f && await f.locator('[data-testid="cardNumber-input"]').count().catch(() => 0)) return f; await sleep(800); }
  return null;
}
// After a Toolkit payment: 3DS or a bank may need the redirect button the page offers (#tk-go-btn).
async function afterToolkit(page) {
  await sleep(6000);
  const go = page.locator('#tk-go-btn');
  if (await go.count() && await go.isVisible()) { await go.click(); await payOnRapyd(page); }
}

async function timeline(page) {
  return page.locator('#dev-events').evaluate((el) => ({
    names: [...el.querySelectorAll('.ev strong')].map((s) => s.textContent),
    noNote: [...el.querySelectorAll('.ev')].filter((e) => !e.querySelector('.note')?.textContent.trim()).map((e) => e.querySelector('strong')?.textContent),
  }));
}
async function finish(rec, page, errs, ext, expectTl = []) {
  const tl = await timeline(page).catch(() => ({ names: [], noNote: ['(no timeline)'] }));
  const missing = expectTl.filter((re) => !tl.names.some((n) => re.test(n))).map(String);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth).catch(() => 0);
  const m = rec.msg ?? await msg(page);
  const wrongName = rec.flow !== 'link' && /Hosted Checkout Page/.test(m);
  const ok = rec.ok && !missing.length && !tl.noNote.length && overflow <= 0 && !errs.length && !wrongName;
  out({ ...rec, ok, msg: m.slice(0, 160), missingTimeline: missing, entriesWithoutNote: tl.noNote, overflow, errors: errs, rapydErrors: ext.length, wrongName });
}

async function runCase(flow, c) {
  const { ctx, page, errs, ext } = await newPage();
  const rec = { flow, country: c, ok: false };
  try {
    await open(page, c);
    if (['direct', 'auth', 'pan', 'stored', 'fx'].includes(flow)) {
      if (flow === 'fx' && USD.includes(c)) return out({ ...rec, ok: true, na: 'USD country: no FX' });
      if (flow === 'stored' && !SAVE.includes(c)) return out({ ...rec, ok: true, na: 'sandbox does not save cards here' });
      if (flow === 'pan' && !PAN.includes(c)) return out({ ...rec, ok: true, na: 'card type without network_reference_id' });
      await pick(page, 'direct');
      if (flow !== 'direct') await page.locator('[data-tds="false"]').click();
      if (flow === 'auth') await page.locator('[data-capture="false"]').click();
      if (flow === 'stored') await page.locator('[data-save="unscheduled"]').click();
      if (flow === 'fx') { await page.locator('[data-fx="buy"]').click(); await sleep(1500); }
      await page.locator('#direct-btn').click();
      await waitMsg(page, /CLO|ACT|ERR|3D Secure|Error|error/);
      await sleep(1500);
      if (await page.locator('#direct-3ds').isVisible().catch(() => false)) {
        rec.tds = 'modal';
        await page.locator('#direct-3ds').click(); await sleep(2500);
        if (await page.evaluate(() => document.querySelector('#tds-modal')?.open)) {
          const f = page.frames().find((x) => /3ds-payment/.test(x.url()));
          await threeDs(f); await page.waitForFunction(() => !document.querySelector('#tds-modal').open, null, { timeout: 30000 });
        } else await payOnRapyd(page);
      }
      if (flow === 'auth') {
        rec.authMsg = await waitMsg(page, /ACT|CLO|Error/);
        await page.locator('button[data-op="capture"]').click();
      }
      rec.msg = await waitMsg(page, /CLO|ERR|Error|rechaz/);
      rec.ok = /CLO/.test(rec.msg);
      if (rec.ok && flow === 'direct') {
        await page.locator('button[data-op="refund"]').click();
        rec.refund = await waitMsg(page, /reembols|Reembols|refund/i, 20000);
        rec.ok = /reembols/i.test(rec.refund);
      }
      if (rec.ok && flow === 'stored') {
        await page.locator('#stored [data-stored="unscheduled"]').click();
        await sleep(9000);
        rec.run = (await page.locator('#stored').innerText()).replace(/\s+/g, ' ').match(/payment_\w+[^|]{0,40}(CLO|ACT|ERR)/)?.[0] || '';
        rec.ok = /CLO/.test(rec.run);
      }
      if (rec.ok && flow === 'pan') {
        await page.locator('#nrid [data-nrid="unscheduled"]').click();
        await sleep(9000);
        rec.run = (await page.locator('#nrid .stored-run').allInnerTexts()).join(' | ');
        rec.ok = /CLO/.test(rec.run);
      }
      const exp = [/^POST \/v1\/payments$/];
      if (rec.tds) exp.push(/showModal/);
      if (flow === 'fx') exp.push(/GET \/v1\/fx_rates/);
      if (flow === 'auth') exp.push(/capture$/);
      return await finish(rec, page, errs, ext, exp);
    }
    if (flow === 'per' || flow === 'one') {
      await pick(page, flow);
      if (flow === 'per') await page.locator('#methods button').filter({ hasText: 'Tarjeta' }).first().click();
      else { await page.locator('#pick label').filter({ hasText: 'Tarjeta' }).first().click(); await sleep(1500); await page.locator('#pick-pay').click(); }
      let f;
      for (let a = 0; a < 3; a++) {
        await sleep(2500); f = await waitFrame(page);
        if (!f) break;
        try { await fillCard(f); await submitIn(f); break; } catch (e) { if (!/detached/.test(String(e)) || a === 2) throw e; }
      }
      if (!f) { rec.msg = 'Toolkit card form did not appear'; return await finish(rec, page, errs, ext); } await sleep(2500); await fillExtras(f, page).catch(() => {}); if (await f.locator('[data-testid="cardNumber-input"]').count().catch(() => 0)) await submitIn(f).catch(() => {});
      await afterToolkit(page);
      rec.msg = await waitMsg(page, /CLO|ERR|Error|falló|rechaz/);
      rec.ok = /CLO/.test(rec.msg);
      return await finish(rec, page, errs, ext, [/^POST \/v1\/checkout$/, /displayCheckout/, /onCheckoutPayment/]);
    }
    if (flow === 'link') {
      await pick(page, 'link');
      await page.locator('#hosted-btn').click();
      await payOnRapyd(page); await sleep(4000);
      rec.msg = await waitMsg(page, /CLO|ERR|Error/);
      rec.ok = /CLO/.test(rec.msg);
      return await finish(rec, page, errs, ext, [/^POST \/v1\/checkout$/, /window\.location\.href/, /^← /, /^GET \/v1\/checkout\//]);
    }
    if (flow === 'plink') {
      await pick(page, 'plink');
      await page.locator('#plink-create').click();
      await page.locator('#plink-out').waitFor({ state: 'visible', timeout: 20000 });
      const [tab] = await Promise.all([page.context().waitForEvent('page'), page.locator('#plink-btn').click()]);
      rec.tab = await payOnRapyd(tab, true); await tab.close();
      const end = Date.now() + 40000;
      while (Date.now() < end && !(await page.locator('#dev-events .ev strong').allInnerTexts()).some((n) => /PAYMENT_COMPLETED/.test(n))) await sleep(2000);
      rec.msg = rec.tab === 'thanks' ? 'paid in the other tab' : `tab ended at ${rec.tab}`;
      rec.ok = rec.tab === 'thanks';
      return await finish(rec, page, errs, ext, [/^POST \/v1\/hosted\/collect\/payments$/, /window\.open/, /Webhook PAYMENT_COMPLETED/]);
    }
    if (flow === 'apm') {
      await pick(page, 'apm');
      const body = page.locator('.option-body[data-for="apm"]');
      const cats = body.locator(':scope button').filter({ hasNotText: /Copiar|diagrama|Documentación/ });
      if (NO_APM.includes(c)) { rec.ok = !(await page.locator('input[name="pay"][value="apm"]').evaluate((e) => !!e.closest('label').offsetParent)); rec.na = 'option hidden by design'; return await finish(rec, page, errs, ext); }
      await cats.first().click(); await sleep(3000);
      await body.getByRole('button', { name: /^Pagar/ }).click();
      rec.created = await waitMsg(page, /ACT|CLO|Error|error/);
      if (await page.locator('button[data-op="complete"]').count()) await page.locator('button[data-op="complete"]').click();
      rec.msg = await waitMsg(page, /CLO|Error|ERR/);
      rec.ok = /CLO/.test(rec.msg);
      return await finish(rec, page, errs, ext, [/^POST \/v1\/payments$/, /completePayment/]);
    }
    if (flow === 'savecard') {
      await pick(page, 'savecard');
      if (!SAVE.includes(c)) { rec.note = (await page.locator('.option-body[data-for="savecard"]').innerText()).replace(/\s+/g, ' ').slice(0, 140); rec.ok = true; rec.na = 'sandbox does not save cards here (by design: note shown)'; return await finish(rec, page, errs, ext); }
      await page.locator('#sc-tk').click();
      const f = await waitFrame(page, /collect\/card/);
      if (!f) { rec.msg = 'save-card form did not appear'; return await finish(rec, page, errs, ext); }
      await fillCard(f); await submitIn(f);
      for (let i = 0; i < 30 && !(await page.locator('[data-sc-charge]').count()); i++) {
        const t3 = page.frames().find((x) => /3ds-payment/.test(x.url()));
        if (t3 && await t3.locator('input').count().catch(() => 0)) { await threeDs(t3).catch(() => {}); await sleep(3000); }
        await sleep(1500);
      }
      if (!(await page.locator('[data-sc-charge]').count())) { rec.msg = 'card not saved'; rec.frames = page.frames().map((x) => x.url().slice(0, 90)); rec.text = (await page.locator('.option-body[data-for="savecard"]').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 400); if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${c}-${browserName}-savecard.png`, fullPage: true }); return await finish(rec, page, errs, ext); }
      await page.locator('[data-sc-charge][data-it="unscheduled"]').first().click();
      await sleep(9000);
      rec.charge = (await page.locator('.option-body[data-for="savecard"]').innerText()).match(/payment_\w+[^\n]*(CLO|ACT|ERR)/)?.[0] || '';
      rec.ok = /CLO/.test(rec.charge);
      return await finish(rec, page, errs, ext, [/^POST \/v1\/hosted\/collect\/card$/, /displayToolkit/, /onSaveCardDetailsSuccess/, /^POST \/v1\/payments$/]);
    }
    if (flow === 'group') {
      await pick(page, 'group');
      await page.locator('#gp-btn').click();
      rec.msg = await waitMsg(page, /closed|Error|error|ERR/, 60000);
      rec.ok = /closed/.test(rec.msg);
      if (rec.ok) { await page.locator('[data-gp="refund"]').click(); rec.refund = await waitMsg(page, /reembols/i, 30000); rec.ok = /reembols/i.test(rec.refund); }
      return await finish(rec, page, errs, ext, [/^POST \/v1\/payments\/group_payments$/]);
    }
    if (flow === 'sub') {
      await pick(page, 'sub');
      const go = page.locator('#sub-go');
      if (c !== 'MX') { rec.ok = await go.isDisabled().catch(() => true); rec.na = 'only Mexico completes subscriptions in the sandbox (disabled elsewhere)'; return await finish(rec, page, errs, ext); }
      await go.click();
      await payOnRapyd(page);
      rec.msg = await waitMsg(page, /Suscripción activa|Error|error/);
      rec.ok = /Suscripción activa/.test(rec.msg);
      return await finish(rec, page, errs, ext, [/^POST \/v1\/checkout\/subscriptions$/, /^← /, /GET \/v1\/invoices/]);
    }
    if (flow === 'wallets') {
      const shown = await page.locator('input[name="pay"][value="wallets"]').evaluate((e) => !!e.closest('label').offsetParent);
      if (!WALLETS.includes(c)) { rec.ok = !shown; rec.na = 'no wallets in this country (option hidden)'; return await finish(rec, page, errs, ext); }
      await pick(page, 'wallets');
      await sleep(8000);
      rec.ok = page.frames().some((x) => /pay\.google\.com/.test(x.url()));
      rec.msg = rec.ok ? 'Google Pay button rendered (payment not possible headless)' : 'no Google Pay frame';
      return await finish(rec, page, errs, ext, [/displayCheckout/]);
    }
    if (flow === 'static') {
      const res = [];
      for (const lang of ['es', 'en', 'pt', 'he']) for (const w of [1440, 390]) {
        await page.setViewportSize({ width: w, height: 900 });
        await open(page, c, lang);
        await pick(page, 'direct');
        const o = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        if (o > 0) res.push(`${lang}@${w}: +${o}px`);
      }
      rec.ok = !res.length; rec.msg = res.join(', ') || '4 languages × 1440/390: no overflow';
      return await finish(rec, page, errs, ext);
    }
  } catch (e) {
    const t = String(e); rec.ok = false; rec.msg = `script: ${t.split('\n')[0].slice(0, 120)} ${(t.match(/(?:waiting for|locator resolved to) [^\n]*/) || [''])[0].slice(0, 140)}`;
    return await finish(rec, page, errs, ext);
  } finally { await ctx.close(); }
}

for (const flow of FLOWS) for (const c of COUNTRIES) await runCase(flow, c);
await browser.close();
