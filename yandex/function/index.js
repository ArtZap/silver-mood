// Точка входа Yandex Cloud Function: index.handler
const { createStore } = require("./src/store");
const { handleUpdate, tg } = require("./src/bot");

function makeEnv(fetchImpl) {
  const env = { ...process.env };
  env.SITE_URL = env.SITE_URL || `https://${env.SITE_BUCKET}.website.yandexcloud.net/`;
  env.store = createStore(env, fetchImpl);
  return env;
}

const reply = (statusCode, body, json = false) => ({
  statusCode,
  headers: { "content-type": json ? "application/json; charset=utf-8" : "text/plain; charset=utf-8" },
  body: json ? JSON.stringify(body) : body,
});

module.exports.handler = async function (event, context) {
  const env = makeEnv();
  const headers = Object.fromEntries(Object.entries(event.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const query = event.queryStringParameters || {};

  // Одноразовая настройка: открыть в браузере <адрес функции>?setup=<WEBHOOK_SECRET>
  if (event.httpMethod === "GET" && query.setup !== undefined) {
    if (query.setup !== env.WEBHOOK_SECRET) return reply(403, "forbidden");
    const url = env.WEBHOOK_URL || `https://functions.yandexcloud.net/${context.functionName}`;
    return reply(200, {
      webhook_url: url,
      webhook: await tg(env, "setWebhook", {
        url,
        secret_token: env.WEBHOOK_SECRET,
        max_connections: 1, // апдейты по одному — фото из альбома не перемешаются
        allowed_updates: ["message", "callback_query"],
      }),
      commands: await tg(env, "setMyCommands", {
        commands: [
          { command: "start", description: "Как добавить работу" },
          { command: "list", description: "Мои работы на сайте" },
          { command: "cancel", description: "Отменить" },
        ],
      }),
      bot: await tg(env, "getMe", {}),
      site: env.SITE_URL,
    }, true);
  }

  if (event.httpMethod === "POST") {
    if (headers["x-telegram-bot-api-secret-token"] !== env.WEBHOOK_SECRET) return reply(403, "forbidden");
    const raw = event.isBase64Encoded ? Buffer.from(event.body || "", "base64").toString("utf8") : event.body;
    try {
      await handleUpdate(env, JSON.parse(raw || "{}"));
    } catch (e) {
      console.error(e);
    }
    return reply(200, "ok"); // всегда 200, чтобы Telegram не повторял апдейт
  }

  return reply(200, "Silver Mood bot is running");
};

module.exports.makeEnv = makeEnv;
