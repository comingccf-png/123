// SOK stats → Telegram. Cloudflare Worker with a KV namespace (binding: STATS) and a daily cron.
// Secrets: TG_TOKEN (bot token from @BotFather), TG_CHAT (your chat id), ADMIN_KEY (any long random string).
// The site sends anonymous counters to POST /event; a daily digest goes to Telegram at the cron time.

const FIELDS = ['visits', 'uploads', 'runs', 'done', 'shorts', 'engine_gpu', 'engine_cpu', 'left_landing', 'left_uploaded', 'left_working'];
const CORS = { 'Access-Control-Allow-Origin': 'https://sok-ai-web.pages.dev', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Key' };
const today = () => new Date().toISOString().slice(0, 10);

async function addCounts(env, day, counts) {
  const key = 'd-' + day;
  const cur = JSON.parse((await env.STATS.get(key)) || '{}');
  for (const f of FIELDS) if (counts[f]) cur[f] = (cur[f] || 0) + Math.max(0, Math.min(1000, Math.floor(counts[f])));
  await env.STATS.put(key, JSON.stringify(cur), { expirationTtl: 60 * 60 * 24 * 400 });
  return cur;
}

function fmt(day, c) {
  const left = (c.left_landing || 0) + (c.left_uploaded || 0) + (c.left_working || 0);
  return `📊 SOK, ${day}\n` +
    `Визиты: ${c.visits || 0}\nЗагрузили видео: ${c.uploads || 0}\nЗапустили нарезку: ${c.runs || 0}\n` +
    `Готово: ${c.done || 0} (шортсов: ${c.shorts || 0})\nДвижок: видеокарта ${c.engine_gpu || 0}, процессор ${c.engine_cpu || 0}\n` +
    `Ушли: ${left} (без видео ${c.left_landing || 0}, после загрузки ${c.left_uploaded || 0}, во время нарезки ${c.left_working || 0})`;
}

async function tg(env, text) {
  const r = await fetch(`https://api.telegram.org/bot${env.TG_TOKEN}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: env.TG_CHAT, text, disable_web_page_preview: true }),
  });
  if (!r.ok) throw new Error('telegram ' + r.status);
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/event') {
      let body; try { body = await request.json(); } catch { return new Response('bad json', { status: 400, headers: CORS }); }
      await addCounts(env, today(), body || {});
      return new Response('ok', { headers: CORS });
    }
    // Manual digest for today or a given day: GET /digest?key=ADMIN_KEY&day=YYYY-MM-DD
    if (request.method === 'GET' && url.pathname === '/digest') {
      if (url.searchParams.get('key') !== env.ADMIN_KEY) return new Response('forbidden', { status: 403 });
      const day = url.searchParams.get('day') || today();
      const c = JSON.parse((await env.STATS.get('d-' + day)) || '{}');
      await tg(env, fmt(day, c));
      return new Response('sent', { headers: CORS });
    }
    return new Response('SOK stats worker', { headers: CORS });
  },
  // Daily digest for yesterday (runs by the cron trigger).
  async scheduled(_event, env) {
    const y = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const c = JSON.parse((await env.STATS.get('d-' + y)) || '{}');
    await tg(env, fmt(y, c));
  },
};
