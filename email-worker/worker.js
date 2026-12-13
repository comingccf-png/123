// Cloudflare Worker: receives { email, message } from the SOK site and sends
// the email via Mailjet's free tier (200/day). No library, just fetch.
//
// Secrets (set in Cloudflare dashboard → Settings → Variables):
//   MAILJET_KEY     — Mailjet API public key
//   MAILJET_SECRET  — Mailjet API secret key
//   FROM_EMAIL      — your verified sender (e.g. your Gmail you registered in Mailjet)
//   FROM_NAME       — display name, e.g. "SOK"
//   ALLOWED_ORIGIN  — the site that may call this worker, e.g. "https://comingccf-png.github.io"

const CORS = (origin) => ({
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
});

// Very small per-IP rate limit (the Worker runs stateless; we use the cache API).
async function tooMany(request) {
  const ip = request.headers.get('cf-connecting-ip') || 'x';
  const key = new Request('https://sok-limit/' + ip);
  const cache = caches.default;
  const prev = await cache.match(key);
  if (prev) return true;
  const resp = new Response('1', { headers: { 'Cache-Control': 'max-age=30' } });
  await cache.put(key, resp);
  return false;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allow = env.ALLOWED_ORIGIN || origin;
    const cors = CORS(allow);
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (request.method !== 'POST') return new Response('POST only', { status: 405, headers: cors });
    if (env.ALLOWED_ORIGIN && origin && origin !== env.ALLOWED_ORIGIN) {
      return new Response('origin not allowed', { status: 403, headers: cors });
    }
    if (await tooMany(request)) return new Response('too many requests, wait 30 s', { status: 429, headers: cors });

    let body;
    try { body = await request.json(); } catch { return new Response('bad json', { status: 400, headers: cors }); }
    const email = (body.email || '').trim().toLowerCase();
    const text  = (body.message || 'Готово').toString().slice(0, 500);
    const subject = (body.subject || 'SOK: нарезка готова').toString().slice(0, 120);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return new Response('bad email', { status: 400, headers: cors });

    const auth = btoa(`${env.MAILJET_KEY}:${env.MAILJET_SECRET}`);
    const payload = {
      Messages: [{
        From: { Email: env.FROM_EMAIL, Name: env.FROM_NAME || 'SOK' },
        To:   [{ Email: email }],
        Subject: subject,
        TextPart: text + '\n\nОткройте сайт SOK, чтобы скачать нарезку:\nhttps://comingccf-png.github.io/123/',
      }],
    };
    const r = await fetch('https://api.mailjet.com/v3.1/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Basic ' + auth },
      body: JSON.stringify(payload),
    });
    if (!r.ok) return new Response('upstream: ' + r.status, { status: 502, headers: cors });
    return new Response('ok', { headers: cors });
  },
};
