# SOK → Telegram: ежедневная статистика

Воркер принимает анонимные счётчики с сайта, копит по дням и раз в сутки присылает сводку в Telegram.
Токен бота хранится в Cloudflare (секрет), на сайте его нет.

## Что нужно сделать (10 минут, на твоих аккаунтах)
1. **Telegram-бот.** В Telegram открой **@BotFather** → `/newbot` → придумай имя → скопируй **токен** (вида `123456:ABC...`).
2. **Свой chat id.** Напиши своему боту любое сообщение, затем открой в браузере
   `https://api.telegram.org/bot<ТОКЕН>/getUpdates` → найди `"chat":{"id": ЧИСЛО}` — это и есть chat id.
3. **Cloudflare Worker.** Workers & Pages → Create → Worker → имя `sok-stats` → Deploy → Edit code → вставь `worker.js` → Save and deploy.
4. **KV-хранилище.** Storage & databases → KV → Create namespace → имя `sok-stats`. Затем в воркере Settings → Bindings → Add → KV namespace → имя переменной **`STATS`**, namespace `sok-stats`.
5. **Секреты.** Settings → Variables and Secrets → Add (тип Secret): `TG_TOKEN`, `TG_CHAT`, `ADMIN_KEY` (любая длинная случайная строка).
6. **Расписание.** Settings → Triggers → Cron Triggers → `0 18 * * *` (ежедневно в 18:00 UTC = 21:00 по Москве).
7. Скопируй URL воркера (`https://sok-stats.<ник>.workers.dev`) и пришли мне — я подключу его к сайту.

Проверка: открой `https://sok-stats.<ник>.workers.dev/digest?key=ADMIN_KEY` — в Telegram придёт сводка за сегодня.
