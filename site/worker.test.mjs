import { test } from 'node:test';
import assert from 'node:assert/strict';
import site from './worker.mjs';

const env = {
  SITE_USER: 'demo', SITE_PASSWORD: 'pw-for-tests',
  ASSETS: { fetch: async () => new Response('<html>store</html>', { headers: { 'content-type': 'text/html' } }) },
  API: { fetch: async (r) => { env.last = r; return new Response('{}'); } },
};
const basic = (u, p) => ({ authorization: 'Basic ' + btoa(`${u}:${p}`) });
const get = (path, headers = {}, e = env) => site.fetch(new Request('https://store.example' + path, { headers }), e);

test('every path needs the login; a wrong or missing one gets 401 with a Basic challenge', async () => {
  for (const h of [{}, basic('demo', 'nope'), basic('x', 'pw-for-tests'), { authorization: 'Basic !!!' }, { authorization: 'Bearer pw-for-tests' }]) {
    for (const path of ['/', '/api/methods?country=CO']) {
      const r = await get(path, h);
      assert.equal(r.status, 401);
      assert.match(r.headers.get('www-authenticate'), /^Basic /);
    }
  }
});

test('with no password configured the site stays closed', async () => {
  assert.equal((await get('/', basic('demo', ''), { ...env, SITE_PASSWORD: '' })).status, 401);
});

test('logged in: the page comes from the assets, not indexed, no referrer', async () => {
  const r = await get('/', basic('demo', 'pw-for-tests'));
  assert.equal(r.status, 200);
  assert.equal(await r.text(), '<html>store</html>');
  assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
});

test('/api/* goes to the API Worker without the login header, with this site as origin', async () => {
  await get('/api/methods?country=CO&lang=es', basic('demo', 'pw-for-tests'));
  const r = env.last;
  assert.equal(new URL(r.url).pathname + new URL(r.url).search, '/methods?country=CO&lang=es');
  assert.equal(r.headers.get('origin'), 'https://store.example');
  assert.equal(r.headers.get('authorization'), null);
  await site.fetch(new Request('https://store.example/api/card-pages', { method: 'POST', headers: { ...basic('demo', 'pw-for-tests'), 'content-type': 'application/json' }, body: '{"country":"MX"}' }), env);
  assert.equal(env.last.method, 'POST');
  assert.equal(await env.last.text(), '{"country":"MX"}');
});
