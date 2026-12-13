# SOK e-mail notifier — Cloudflare Worker

Отправляет письмо на почту пользователя, когда нарезка на сайте SOK готова.
Статический сайт не умеет слать письма, поэтому нужен крошечный бесплатный бэкенд.

**Бесплатные лимиты:** Cloudflare Workers — 100 000 запросов в день. Mailjet — 200 писем в день.

## Как запустить (10 минут)

### 1. Mailjet — бесплатный «почтовый курьер»
1. Открой [mailjet.com](https://www.mailjet.com/) → **Sign up free**.
2. Подтверди e-mail (на который Mailjet прислал ссылку).
3. В настройках: **Senders & Domains** → **Add a sender address** → укажи свой Gmail (или любой), подтверди ссылку в письме.
4. **Account Settings** → **API Keys** → скопируй **API Key** (public) и **Secret Key**.

### 2. Cloudflare — бесплатный бэкенд
1. Открой [dash.cloudflare.com/sign-up](https://dash.cloudflare.com/sign-up), зарегистрируйся.
2. В левом меню: **Workers & Pages** → **Create** → **Create Worker**.
3. Имя: `sok-email`. Нажми **Deploy** (появится пустой «Hello world»).
4. **Edit code**: вставь содержимое файла `worker.js` из этой папки, нажми **Save and deploy**.
5. Вкладка **Settings** → **Variables and Secrets** → **Add** (по очереди, тип **Secret**):
   - `MAILJET_KEY` = API Key из шага 1.4
   - `MAILJET_SECRET` = Secret Key из шага 1.4
   - `FROM_EMAIL` = тот самый подтверждённый e-mail из шага 1.3
   - `FROM_NAME` = `SOK`
   - `ALLOWED_ORIGIN` = `https://comingccf-png.github.io`
6. На вкладке **Settings** → **Domains & Routes** скопируй URL воркера (вида `https://sok-email.<твой-ник>.workers.dev`).

### 3. Подключить к сайту
В браузере на сайте SOK открой консоль (F12 → Console) и один раз выполни:
```js
localStorage.setItem('SOK_EMAIL_URL', 'https://sok-email.<твой-ник>.workers.dev');
```
Готово — теперь в опциях появится поле «Письмо на почту», при готовности придёт уведомление.

## Проверка
Тестовый запрос из любой консоли:
```js
fetch('https://sok-email.<твой-ник>.workers.dev', {
  method: 'POST',
  headers: {'Content-Type':'application/json'},
  body: JSON.stringify({ email: 'ты@gmail.com', message: 'Тест SOK' }),
}).then(r=>r.text()).then(console.log);
```
Через несколько секунд должно прилететь письмо.
