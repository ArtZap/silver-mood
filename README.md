# Silver Mood: сайт украшений + бот-админка

- `docs/` — сайт (GitHub Pages). Товары лежат в `docs/data/products.json`, фото в `docs/images/`.
- `bot/` — Telegram-бот на Cloudflare Workers. Друг шлёт боту фото с названием и ценой, бот коммитит их в репозиторий, и GitHub Pages обновляет сайт примерно за минуту.

Всё бесплатно: GitHub Pages + Cloudflare Workers (free) + D1 (free, хранит черновики).

```
Друг → бот в Telegram → Cloudflare Worker → GitHub API (1 коммит) → GitHub Pages
```

Управлять ботом могут только ID из `OWNER_IDS`. Остальным бот отвечает ссылкой на сайт.

---

## Запуск (один раз, ~20 минут)

### 1. Репозиторий и сайт

1. Создай на GitHub **публичный** репозиторий `silver-mood` (на бесплатном аккаунте Pages работает только для публичных).
2. Залей туда проект:
   ```bash
   cd silver-mood
   git init && git add . && git commit -m "init"
   git branch -M main
   git remote add origin git@github.com:ArtZap/silver-mood.git
   git push -u origin main
   ```
3. В репозитории открой **Settings → Pages → Build and deployment**: Source — *Deploy from a branch*, Branch — `main`, папка — `/docs`. Save.
4. В `docs/js/config.js` пропиши **ник друга в Telegram** (`telegram: "nickname"` без @), валюту и тексты. Закоммить.

Через минуту сайт будет по адресу `https://artzap.github.io/silver-mood/`.

### 2. Токен GitHub для бота

GitHub → аватар → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**:
- Repository access: **Only select repositories** → `silver-mood`
- Permissions → Repository permissions → **Contents: Read and write**
- Expiration — максимальный срок. Поставь себе напоминание его продлить: когда токен истечёт, бот начнёт писать ошибку.

Скопируй токен, он понадобится на шаге 3.

### 3. Бот на Cloudflare

Зарегистрируйся на https://dash.cloudflare.com (бесплатно, без карты). Дальше:

```bash
cd bot
npm install
npx wrangler login                        # откроется браузер

npx wrangler d1 create silver-mood-bot    # выведет database_id
```

Открой `bot/wrangler.toml`:
- вставь `database_id`;
- проверь `GITHUB_REPO` и `SITE_URL` (если репозиторий называется иначе);
- `OWNER_IDS` — уже стоят ID друга и твой.

Секреты (в файлы их не пишем никогда):

```bash
npx wrangler secret put BOT_TOKEN         # токен от @BotFather
npx wrangler secret put GITHUB_TOKEN      # токен из шага 2
openssl rand -hex 24                      # придумает секрет вебхука, скопируй
npx wrangler secret put WEBHOOK_SECRET    # вставь его

npx wrangler deploy                       # выведет адрес вида https://silver-mood-bot.<ты>.workers.dev
```

Подключи бота к Telegram, открыв в браузере:

```
https://silver-mood-bot.<ты>.workers.dev/setup?key=<WEBHOOK_SECRET>
```

Если в ответе `"webhook": true`, всё работает. Таблицы в D1 бот создаст сам.

### 4. Передать другу

Друг открывает бота и жмёт **Start**. Бот сам покажет кнопки и подсказку. Текст для друга:

> Чтобы добавить работу: пришли боту фото (можно несколько сразу), в подписи — название и цену, например
> «Серьги с камнем
> 700»
> и нажми «✅ Опубликовать». Через минуту работа будет на сайте.
> Отметить «продано», поменять цену или удалить — кнопка «📋 Мои работы».

Шесть демо-товаров на сайте — заглушки. Друг может удалить их через «📋 Мои работы», или просто очисти `docs/data/products.json` до `{"products": []}` и удали `docs/images/demo-*`.

---

## Что умеет бот

| Действие | Как |
|---|---|
| Добавить работу | фото (1–10, можно альбомом) + подпись «название, цена» → ✅ Опубликовать |
| Исправить перед публикацией | просто отправить новое сообщение с названием/ценой, дослать фото |
| Категория | угадывается по названию (кольцо, серьги, подвеска, браслет), можно выбрать кнопкой |
| Продано / снова в наличии | 📋 Мои работы → работа → 🏷 Продано |
| Цена, название, категория | 📋 Мои работы → работа → 💰 / ✏️ / 📂 |
| Удалить | 📋 Мои работы → работа → 🗑 (фото тоже удаляются из репозитория) |

Цену понимает в форматах `700`, `1 500`, `1500 ₽`, `Кольцо — 3500р`, `договорная`.

## Разработка

```bash
cd bot && npm test     # прогон бота на подменённых Telegram/GitHub/D1
npx wrangler tail      # живые логи воркера
```

Сайт локально: `cd docs && python3 -m http.server`, затем открыть http://localhost:8000

## Если что-то не так

- **Бот молчит** — открой `/setup?key=...` ещё раз и посмотри логи через `npx wrangler tail`.
- **«GitHub … 401/403»** — токен истёк или у него нет прав *Contents: Read and write* на этот репозиторий. Создай новый и выполни `npx wrangler secret put GITHUB_TOKEN`.
- **Работа не появилась на сайте** — проверь вкладку *Actions* в репозитории: там видно сборку Pages.
