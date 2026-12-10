// Password-protected copy of the store for live demos: a neutral URL, the page and the API behind one login.
// The API is the existing Worker, reached through a service binding (env.API), so its keys stay where they are.
const enc = new TextEncoder();
// Compare SHA-256 digests byte by byte, so the check takes the same time whatever the guess.
async function same(a, b) {
  const [x, y] = await Promise.all([a, b].map((v) => crypto.subtle.digest('SHA-256', enc.encode(v))));
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let d = 0;
  for (let i = 0; i < u.length; i++) d |= u[i] ^ v[i];
  return d === 0;
}
async function authorized(req, env) {
  if (!env.SITE_USER || !env.SITE_PASSWORD) return false; // nothing configured: closed, never open
  const m = (req.headers.get('authorization') || '').match(/^Basic ([A-Za-z0-9+/=]+)$/);
  if (!m) return false;
  let pair = '';
  try { pair = atob(m[1]); } catch { return false; }
  const i = pair.indexOf(':');
  if (i < 1) return false;
  const [u, p] = await Promise.all([same(pair.slice(0, i), env.SITE_USER), same(pair.slice(i + 1), env.SITE_PASSWORD)]);
  return u && p;
}
export default {
  async fetch(req, env) {
    if (!(await authorized(req, env))) {
      return new Response('Login required', { status: 401, headers: { 'www-authenticate': 'Basic realm="Store demo", charset="UTF-8"', 'cache-control': 'no-store' } });
    }
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      const target = new URL(url.pathname.slice(4) + url.search, 'https://api.internal');
      const headers = new Headers(req.headers);
      headers.delete('authorization');
      headers.set('origin', url.origin); // the API picks this site's return URLs from it (GET requests may not carry one)
      return env.API.fetch(new Request(target, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : await req.arrayBuffer() }));
    }
    const res = await env.ASSETS.fetch(req);
    const out = new Response(res.body, res);
    out.headers.set('x-robots-tag', 'noindex, nofollow');
    out.headers.set('referrer-policy', 'no-referrer');
    return out;
  },
};
