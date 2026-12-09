// Signed calls to Rapyd's sandbox API, per docs.rapyd.net/en/request-signatures.html
import crypto from 'node:crypto';

export const BASE_URL = 'https://sandboxapi.rapyd.net';

// signature = base64(hex(HMAC-SHA256(secret, method+path+salt+timestamp+access+secret+body)))
export function sign({ method, path, salt, timestamp, accessKey, secretKey, body }) {
  const toSign = method.toLowerCase() + path + salt + timestamp + accessKey + secretKey + body;
  const hex = crypto.createHmac('sha256', secretKey).update(toSign, 'utf8').digest('hex');
  return Buffer.from(hex, 'utf8').toString('base64');
}

export async function rapyd(method, path, payload, { accessKey, secretKey }) {
  const body = payload ? JSON.stringify(payload) : '';
  const salt = crypto.randomBytes(8).toString('hex');
  const timestamp = String(Math.floor(Date.now() / 1000));
  const res = await fetch(BASE_URL + path, {
    method: method.toUpperCase(),
    headers: {
      'content-type': 'application/json',
      access_key: accessKey,
      salt,
      timestamp,
      idempotency: timestamp + salt,
      signature: sign({ method, path, salt, timestamp, accessKey, secretKey, body }),
    },
    body: body || undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json?.status?.status !== 'SUCCESS') {
    const s = json?.status || {};
    // Only Rapyd's status fields are reported: never headers or keys.
    throw new Error(`${method.toUpperCase()} ${path} -> HTTP ${res.status} ${s.error_code || ''} ${s.response_code || ''} ${s.message || ''}`.trim());
  }
  return json.data;
}
