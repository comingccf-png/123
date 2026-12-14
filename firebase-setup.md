# Firebase Google Sign-In — как включить (10 минут)

Сайт работает и без Firebase. Это нужно только если хочешь, чтобы список готовых нарезок следовал за пользователем между устройствами.
Сами видео по-прежнему лежат в браузере — в облако уходят только маленькие строки-записи (id, имя, длина, текст поста).

## 1. Создай Firebase-проект
1. Открой [console.firebase.google.com](https://console.firebase.google.com/), войди со своим Google-аккаунтом.
2. **Add project** → имя `sok` (или любое), выключи Google Analytics (не нужен) → Create.

## 2. Включи Google Sign-In
1. Слева: **Build → Authentication → Get started**.
2. **Sign-in method → Google → Enable**. Укажи любое public-facing name и свою support email. Save.
3. Если спросит про домены — нажми **Add domain** и впиши `comingccf-png.github.io`.

## 3. Включи Firestore (для списка нарезок)
1. Слева: **Build → Firestore Database → Create database**.
2. Регион — ближайший, **Start in production mode**.
3. Вкладка **Rules** → вставь это и **Publish**:
```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{uid}/cuts/{doc=**} {
      allow read, write: if request.auth != null && request.auth.uid == uid;
    }
    match /stats/{day} {
      allow read: if request.auth != null && request.auth.token.email == 'comingccff@gmail.com';
      allow create, update: if day.matches('d-[0-9-]+')
        && request.resource.data.keys().hasOnly(['visits','uploads','runs','done','shorts','engine_gpu','engine_cpu','left_landing','left_uploaded','left_working','updated']);
    }
  }
}
```

## 4. Возьми web-конфиг
1. Слева шестерёнка → **Project settings → Your apps**.
2. Нажми иконку `</>` (Web). Имя приложения `sok-web`. **Register app**.
3. Появится JS-объект `firebaseConfig = { apiKey: "...", authDomain: "...", projectId: "...", appId: "..." }`.

## 5. Положи конфиг в сайт
1. В папке сайта сделай файл `firebase-config.json` с нужными полями (образец в `firebase-config.sample.json`).
2. Залей на GitHub-Pages (например `git add firebase-config.json && git commit -m "firebase config" && git push`).
3. Готово: кнопка **Войти** в правом верхнем углу заработает.

## Что видит пользователь
- Жмёт «Войти» → всплывающий Google-попап → зашёл.
- В шапке — его аватар и имя, крестик — выйти.
- На любом устройстве, где он снова зашёл — список прошлых нарезок доступен (видео качается заново, если на том устройстве их нет).

## Что НЕ попадает в Firebase
- Само видео (всё, что > 100 КБ).
- Исходный файл пользователя.
- Транскрипт целиком.
Отправляется только: `id`, имя, тип, длительность, короткий текст поста, время сохранения, uid.
