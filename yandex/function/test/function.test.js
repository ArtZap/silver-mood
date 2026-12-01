// Прогон функции целиком на подменённых Telegram и Object Storage. Запуск: npm test
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { handler } = require("../index.js");
const { parseCaption, guessCategory, parsePrice } = require("../src/bot.js");

const OWNER = 1453529144;

function makeWorld() {
  const objects = new Map(); // "bucket/key" -> { body: Buffer, type }
  const tgCalls = []; let msgId = 100;
  globalThis.fetch = async (url, opts = {}) => {
    url = String(url);
    const json = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
    if (url.startsWith("https://storage.yandexcloud.net/")) {
      assert.match(opts.headers.authorization, /^AWS4-HMAC-SHA256 Credential=KEY\//);
      const path = decodeURIComponent(new URL(url).pathname.slice(1));
      if (opts.method === "PUT") { objects.set(path, { body: Buffer.from(opts.body), type: opts.headers["content-type"] }); return new Response(""); }
      if (opts.method === "DELETE") { objects.delete(path); return new Response(null, { status: 204 }); }
      const o = objects.get(path);
      return o ? new Response(o.body) : new Response("NoSuchKey", { status: 404 });
    }
    const body = opts.body ? JSON.parse(opts.body) : {};
    if (url.includes("api.telegram.org/file/")) return new Response(new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]));
    if (url.includes("api.telegram.org")) {
      const method = url.split("/").pop();
      tgCalls.push({ method, ...body });
      if (method === "getFile") return json({ ok: true, result: { file_path: `photos/${body.file_id}.jpg` } });
      if (["sendMessage", "editMessageText"].includes(method)) return json({ ok: true, result: { message_id: body.message_id || ++msgId } });
      return json({ ok: true, result: true });
    }
    throw new Error("unexpected fetch " + url);
  };
  Object.assign(process.env, {
    BOT_TOKEN: "t", WEBHOOK_SECRET: "s", OWNER_IDS: `${OWNER},1489531149`, CURRENCY: "₽",
    S3_KEY_ID: "KEY", S3_SECRET: "SECRET", SITE_BUCKET: "site", STATE_BUCKET: "state",
  });
  const ctx = { functionName: "d4e0000000" };
  let upd = 0;
  const post = (update, secret = "s", base64 = false) => {
    const raw = JSON.stringify({ update_id: ++upd, ...update });
    return handler({ httpMethod: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": secret },
      body: base64 ? Buffer.from(raw).toString("base64") : raw, isBase64Encoded: base64 }, ctx);
  };
  const msg = (m, from = OWNER) => post({ message: { message_id: ++upd, chat: { id: from, type: "private" }, from: { id: from }, ...m } });
  const press = (data, message_id) => post({ callback_query: { id: "cb" + upd, from: { id: OWNER }, data, message: { message_id, chat: { id: OWNER } } } });
  const products = () => { const o = objects.get("site/data/products.json"); return o ? JSON.parse(o.body).products : []; };
  const lastText = () => [...tgCalls].reverse().find((c) => c.text)?.text;
  return { msg, press, post, objects, tgCalls, products, lastText, ctx };
}

test("разбор подписи", () => {
  assert.deepEqual(parseCaption("Серьги с камнем\n700"), { title: "Серьги с камнем", price: 700, description: "" });
  assert.deepEqual(parseCaption("Кольцо 925 3 500 ₽"), { title: "Кольцо 925", price: 3500, description: "" });
  assert.deepEqual(parseCaption("Подвеска - 1500р\nСеребро, цепочка 45 см"), { title: "Подвеска", price: 1500, description: "Серебро, цепочка 45 см" });
  assert.equal(parsePrice("договорная").price, null);
  assert.equal(parsePrice("1 200").price, 1200);
  assert.equal(guessCategory("Серёжки-капли"), "Серьги");
});

test("секрет вебхука и чужие пользователи", async () => {
  const w = makeWorld();
  assert.equal((await w.post({ message: {} }, "wrong")).statusCode, 403);
  await w.msg({ photo: [{ file_id: "x" }], caption: "Кольцо 100" }, 777);
  assert.match(w.lastText(), /служебный бот/);
  assert.match(w.lastText(), /site\.website\.yandexcloud\.net/);
  await w.press("pub", 1);
  assert.equal(w.products().length, 0);
});

test("setup ставит вебхук на адрес функции", async () => {
  const w = makeWorld();
  assert.equal((await handler({ httpMethod: "GET", queryStringParameters: { setup: "nope" } }, w.ctx)).statusCode, 403);
  const r = await handler({ httpMethod: "GET", queryStringParameters: { setup: "s" } }, w.ctx);
  assert.equal(r.statusCode, 200);
  const hook = w.tgCalls.find((c) => c.method === "setWebhook");
  assert.equal(hook.url, "https://functions.yandexcloud.net/d4e0000000");
  assert.equal(hook.secret_token, "s");
  assert.equal(hook.max_connections, 1);
});

test("альбом → публикация → продано → цена → название → удаление", async () => {
  const w = makeWorld();
  await w.msg({ text: "/start" });
  assert.match(w.lastText(), /Как добавить работу/);

  await w.msg({ photo: [{ file_id: "s1" }, { file_id: "b1" }], media_group_id: "G", caption: "Серьги с камнем\n700" });
  await w.msg({ photo: [{ file_id: "s2" }, { file_id: "b2" }], media_group_id: "G" }, OWNER);
  assert.equal(w.tgCalls.filter((c) => c.method === "sendMessage" && /Проверь/.test(c.text)).length, 1);
  assert.match(w.lastText(), /Фото: 2/);
  assert.ok(w.objects.has(`state/drafts/${OWNER}.json`), "черновик в приватном бакете");

  await w.press("cat", 102);
  await w.press("dcat:1", 102);
  await w.press("pub", 102);
  const [p] = w.products();
  assert.equal(p.title, "Серьги с камнем");
  assert.equal(p.price, 700);
  assert.equal(p.category, "Серьги");
  assert.deepEqual(p.photos, [`img/${p.id}-1.jpg`, `img/${p.id}-2.jpg`]);
  assert.equal(w.objects.get(`site/img/${p.id}-1.jpg`).type, "image/jpeg");
  assert.ok(!w.objects.has(`state/drafts/${OWNER}.json`), "черновик удалён");
  assert.match(w.lastText(), /Опубликовано/);

  await w.press(`sold:${p.id}`, 500);
  assert.equal(w.products()[0].sold, true);
  await w.press(`price:${p.id}`, 500);
  await w.msg({ text: "непонятно" });
  assert.match(w.lastText(), /Не понял цену/);
  await w.msg({ text: "1 250" });
  assert.equal(w.products()[0].price, 1250);
  await w.press(`title:${p.id}`, 500);
  await w.msg({ text: "Серьги «Капля»" });
  assert.equal(w.products()[0].title, "Серьги «Капля»");
  await w.press(`pcat:${p.id}`, 500);
  await w.press(`pcs:${p.id}:0`, 500);
  assert.equal(w.products()[0].category, "Кольца");

  await w.msg({ text: "📋 Мои работы" });
  assert.match(w.lastText(), /Работы на сайте: 1/);
  await w.press(`del:${p.id}`, 500);
  await w.press(`delok:${p.id}`, 500);
  assert.equal(w.products().length, 0);
  assert.ok(!w.objects.has(`site/img/${p.id}-1.jpg`), "фото удалены");
});

test("тело запроса в base64 тоже понимается", async () => {
  const w = makeWorld();
  await w.post({ message: { message_id: 1, chat: { id: OWNER, type: "private" }, from: { id: OWNER }, text: "/start" } }, "s", true);
  assert.match(w.lastText(), /Как добавить работу/);
});

test("фото без подписи, потом текст; отмена", async () => {
  const w = makeWorld();
  await w.msg({ photo: [{ file_id: "a" }] });
  assert.match(w.lastText(), /название и цену/);
  await w.msg({ text: "Кольцо 925 3 500" });
  assert.match(w.lastText(), /Категория: Кольца/);
  await w.msg({ text: "/cancel" });
  await w.press("pub", 999);
  assert.equal(w.products().length, 0);
  await w.msg({ text: "привет" });
  assert.match(w.lastText(), /сначала пришли её фото/);
});
