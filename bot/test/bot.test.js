// Прогон воркера целиком на подменённых Telegram, D1, KV и статике. Запуск: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.js";
import { parseCaption, parsePrice, guessCategory } from "../src/core.js";

const OWNER = 1453529144;
const INDEX = readFileSync(new URL("../../docs/index.html", import.meta.url), "utf8");

function makeD1() {
  const db = new DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    run: async () => (db.prepare(sql).run(...args), { success: true }),
    all: async () => ({ results: db.prepare(sql).all(...args) }),
  });
  return { prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((s) => s.run())) };
}

function makeWorld() {
  const kv = new Map();
  const IMAGES = {
    put: async (k, v, o) => kv.set(k, { value: v, metadata: o?.metadata }),
    delete: async (k) => kv.delete(k),
    getWithMetadata: async (k) => kv.get(k) || { value: null, metadata: null },
  };
  const tgCalls = []; let msgId = 100;
  globalThis.fetch = async (url, opts = {}) => {
    url = String(url);
    const json = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
    if (url.includes("api.telegram.org/file/")) return new Response(new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]));
    if (url.includes("api.telegram.org")) {
      const method = url.split("/").pop();
      let body = {};
      if (opts.body instanceof FormData) {
        body = Object.fromEntries(opts.body.entries());
        if (body.document) body.documentText = await body.document.text();
      } else if (opts.body) body = JSON.parse(opts.body);
      tgCalls.push({ method, ...body });
      if (method === "getFile") return json({ ok: true, result: { file_path: `photos/${body.file_id}.jpg` } });
      if (["sendMessage", "editMessageText"].includes(method)) return json({ ok: true, result: { message_id: body.message_id || ++msgId } });
      return json({ ok: true, result: true });
    }
    throw new Error("unexpected fetch " + url);
  };
  const env = {
    BOT_TOKEN: "t", WEBHOOK_SECRET: "s", OWNER_IDS: `${OWNER},1489531149`, CURRENCY: "₽", DB: makeD1(), IMAGES,
    ASSETS: { fetch: async () => new Response(INDEX, { headers: { "content-type": "text/html; charset=utf-8" } }) },
  };
  const ctx = { waitUntil() {} };
  let upd = 0;
  const call = (path, init) => worker.fetch(new Request("https://silver.dev" + path, init), env, ctx);
  const post = (update, secret = "s") =>
    call("/webhook", { method: "POST", headers: { "x-telegram-bot-api-secret-token": secret }, body: JSON.stringify({ update_id: ++upd, ...update }) });
  const msg = (m, from = OWNER) => post({ message: { message_id: ++upd, chat: { id: from, type: "private" }, from: { id: from }, ...m } });
  const press = (data, message_id) => post({ callback_query: { id: "cb" + upd, from: { id: OWNER }, data, message: { message_id, chat: { id: OWNER } } } });
  const products = async () => (await (await call("/api/products")).json()).products;
  const lastText = () => [...tgCalls].reverse().find((c) => c.text)?.text;
  const og = (html, prop) => (html.match(new RegExp(`<meta property="${prop}" content="([^"]*)"`)) || [])[1];
  const publish = async (caption, file = "f1") => {
    await msg({ photo: [{ file_id: file }], caption });
    await press("pub", tgCalls.findLast((c) => /Проверь/.test(c.text || ""))?.message_id || 101);
    return (await products())[0];
  };
  return { env, msg, press, post, call, tgCalls, kv, products, lastText, og, publish };
}

test("разбор подписи", () => {
  assert.deepEqual(parseCaption("Серьги с камнем\n700"), { title: "Серьги с камнем", price: 700, description: "" });
  assert.deepEqual(parseCaption("Кольцо 925 3 500 ₽"), { title: "Кольцо 925", price: 3500, description: "" });
  assert.equal(parsePrice("договорная").price, null);
  assert.equal(guessCategory("Кулон луна"), "Подвески");
});

test("доступ: чужие и неверный секрет", async () => {
  const w = makeWorld();
  assert.equal((await w.post({ message: {} }, "wrong")).status, 403);
  await w.msg({ photo: [{ file_id: "x" }], caption: "Кольцо 100" }, 777);
  assert.match(w.lastText(), /служебный бот/);
  assert.equal((await w.products()).length, 0);
  assert.equal((await w.call("/setup?key=nope")).status, 403);
});

test("полный цикл работы с совместимой схемой D1", async () => {
  const w = makeWorld();
  await w.msg({ photo: [{ file_id: "s1" }, { file_id: "b1" }], media_group_id: "G", caption: "Серьги с камнем\n700" });
  await w.msg({ photo: [{ file_id: "s2" }, { file_id: "b2" }], media_group_id: "G" });
  await w.press("pub", 102);
  const [p] = await w.products();
  assert.equal(p.title, "Серьги с камнем");
  assert.deepEqual(p.photos, [`img/${p.id}-1.jpg`, `img/${p.id}-2.jpg`]);
  assert.ok(w.kv.has(`${p.id}-1.jpg`), "в KV ключ без префикса img/ — как в первой версии");
  assert.equal((await w.call(`/img/${p.id}-1.jpg`)).headers.get("content-type"), "image/jpeg");

  await w.press(`sold:${p.id}`, 500);
  assert.equal((await w.products())[0].sold, true);
  await w.press(`price:${p.id}`, 500);
  await w.msg({ text: "1 250" });
  assert.equal((await w.products())[0].price, 1250);
  await w.press(`del:${p.id}`, 500);
  await w.press(`delok:${p.id}`, 500);
  assert.equal((await w.products()).length, 0);
  assert.equal(w.kv.size, 0);
});

test("старые записи первой версии читаются", async () => {
  const w = makeWorld();
  await w.call("/api/products"); // создаёт таблицы
  await w.env.DB.prepare("INSERT INTO products (id,title,price,category,description,photos,sold,created_at) VALUES (?,?,?,?,?,?,?,?)")
    .bind("old1", "Старое кольцо", 900, "Кольца", "", '["old1-1.jpg"]', 0, 1).run();
  const [p] = await w.products();
  assert.deepEqual(p.photos, ["img/old1-1.jpg"]);
});

test("превью для Telegram: главная и конкретная работа", async () => {
  const w = makeWorld();
  let html = await (await w.call("/")).text();
  assert.equal(w.og(html, "og:title"), "Silver Mood");
  assert.equal(w.og(html, "og:image"), "https://silver.dev/apple-touch-icon.png");

  const p = await w.publish("Кольцо «Луна» & камень\n4500\nСеребро 925, размер 17");
  html = await (await w.call("/")).text();
  assert.equal(w.og(html, "og:image"), `https://silver.dev/img/${p.id}-1.jpg`, "на главной — фото последней работы");

  const res = await w.call(`/?p=${p.id}`);
  assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
  html = await res.text();
  assert.equal(w.og(html, "og:title"), "Кольцо «Луна» &amp; камень — 4\u00a0500 ₽");
  assert.equal(w.og(html, "og:description"), "Серебро 925, размер 17");
  assert.equal(w.og(html, "og:url"), `https://silver.dev/?p=${p.id}`);
  assert.equal(w.og(html, "og:type"), "product");
  assert.match(html, /<title>Кольцо «Луна» &amp; камень — 4\u00a0500 ₽ · Silver Mood<\/title>/);
  assert.equal((html.match(/og:title/g) || []).length, 1);

  html = await (await w.call("/?p=nope")).text();
  assert.equal(w.og(html, "og:title"), "Silver Mood", "несуществующая работа — обычное превью");
});

test("кнопка «Ссылка для отправки»", async () => {
  const w = makeWorld();
  const p = await w.publish("Подвеска 2000");
  await w.press(`share:${p.id}`, 500);
  const last = w.tgCalls.at(-1);
  assert.equal(last.method, "sendMessage");
  assert.equal(last.text, `https://silver.dev/?p=${p.id}`);
  assert.equal(last.disable_web_page_preview, undefined, "превью ссылки включено");
});

test("/backup присылает файл со всеми работами", async () => {
  const w = makeWorld();
  await w.publish("Кольцо 100", "a");
  await w.publish("Серьги 200", "b");
  await w.msg({ text: "/backup" });
  const doc = w.tgCalls.findLast((c) => c.method === "sendDocument");
  assert.ok(doc, "sendDocument вызван");
  assert.equal(doc.chat_id, String(OWNER));
  const data = JSON.parse(doc.documentText);
  assert.equal(data.products.length, 2);
  assert.match(doc.caption, /2 работ/);
});
