// Прогон бота целиком на подменённых Telegram, GitHub и D1. Запуск: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import worker, { parseCaption, guessCategory, parsePrice } from "../src/index.js";

const OWNER = 1453529144;

function makeD1() {
  const db = new DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    run: async () => (db.prepare(sql).run(...args), { success: true }),
  });
  return { prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((s) => s.run())) };
}

function makeWorld() {
  const files = new Map([["docs/data/products.json", JSON.stringify({ products: [] })]]);
  const blobs = new Map(); const trees = new Map(); const commits = new Map();
  let n = 0; const sha = () => `sha${++n}`;
  const root = sha(); trees.set(root, new Map(files)); commits.set("c0", { tree: root }); let head = "c0";
  const tgCalls = []; let msgId = 100;

  globalThis.fetch = async (url, opts = {}) => {
    url = String(url);
    const body = opts.body ? JSON.parse(opts.body) : {};
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
    if (url.includes("api.telegram.org/file/")) return new Response(new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]));
    if (url.includes("api.telegram.org")) {
      const method = url.split("/").pop();
      tgCalls.push({ method, ...body });
      if (method === "getFile") return json({ ok: true, result: { file_path: `photos/${body.file_id}.jpg` } });
      if (["sendMessage", "editMessageText"].includes(method)) return json({ ok: true, result: { message_id: body.message_id || ++msgId } });
      return json({ ok: true, result: true });
    }
    const path = url.replace(/^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+/, "");
    const m = opts.method || "GET";
    if (m === "GET" && path.startsWith("/git/ref/heads/")) return json({ object: { sha: head } });
    if (m === "GET" && path.startsWith("/git/commits/")) return json({ tree: { sha: commits.get(path.split("/").pop()).tree } });
    if (m === "GET" && path.startsWith("/contents/")) {
      const [p, q] = path.slice(10).split("?ref=");
      return new Response(trees.get(commits.get(q).tree).get(p));
    }
    if (m === "POST" && path === "/git/blobs") { const s = sha(); blobs.set(s, Buffer.from(body.content, "base64").toString("latin1")); return json({ sha: s }); }
    if (m === "POST" && path === "/git/trees") {
      const t = new Map(trees.get(body.base_tree));
      for (const e of body.tree) e.sha === null ? t.delete(e.path) : t.set(e.path, e.content ?? blobs.get(e.sha));
      const s = sha(); trees.set(s, t); return json({ sha: s });
    }
    if (m === "POST" && path === "/git/commits") { const s = sha(); commits.set(s, { tree: body.tree, parent: body.parents[0], message: body.message }); return json({ sha: s }); }
    if (m === "PATCH" && path.startsWith("/git/refs/heads/")) { head = body.sha; return json({}); }
    throw new Error("unexpected fetch " + m + " " + url);
  };

  const env = {
    BOT_TOKEN: "t", GITHUB_TOKEN: "g", WEBHOOK_SECRET: "s", OWNER_IDS: String(OWNER),
    GITHUB_REPO: "a/b", SITE_DIR: "docs", SITE_URL: "https://a.github.io/b", CURRENCY: "₽", DB: makeD1(),
  };
  let upd = 0;
  const post = (update, secret = "s") =>
    worker.fetch(new Request("https://bot.dev/webhook", {
      method: "POST", headers: { "x-telegram-bot-api-secret-token": secret }, body: JSON.stringify({ update_id: ++upd, ...update }),
    }), env);
  const msg = (m, from = OWNER) => post({ message: { message_id: ++upd, chat: { id: from, type: "private" }, from: { id: from }, ...m } });
  const press = (data, message_id) => post({ callback_query: { id: "cb" + upd, from: { id: OWNER }, data, message: { message_id, chat: { id: OWNER } } } });
  const tree = () => trees.get(commits.get(head).tree);
  const products = () => JSON.parse(tree().get("docs/data/products.json")).products;
  const lastText = () => [...tgCalls].reverse().find((c) => c.text)?.text;
  return { env, msg, press, post, tgCalls, tree, products, lastText, head: () => commits.get(head) };
}

test("разбор подписи", () => {
  assert.deepEqual(parseCaption("Серьги с камнем\n700"), { title: "Серьги с камнем", price: 700, description: "" });
  assert.deepEqual(parseCaption("Кольцо 925 3 500 ₽"), { title: "Кольцо 925", price: 3500, description: "" });
  assert.deepEqual(parseCaption("Подвеска - 1500р\nСеребро, цепочка 45 см"), { title: "Подвеска", price: 1500, description: "Серебро, цепочка 45 см" });
  assert.deepEqual(parseCaption("Браслет\nцена договорная"), { title: "Браслет", price: null, description: "" });
  assert.equal(parsePrice("договорная").price, null);
  assert.equal(parsePrice("1 200").price, 1200);
  assert.equal(parsePrice("абв"), null);
  assert.equal(guessCategory("Серёжки-капли"), "Серьги");
  assert.equal(guessCategory("Кулон луна"), "Подвески");
});

test("чужие не могут управлять, неверный секрет — 403", async () => {
  const w = makeWorld();
  assert.equal((await w.post({ message: {} }, "wrong")).status, 403);
  await w.msg({ photo: [{ file_id: "x" }], caption: "Кольцо 100" }, 777);
  assert.match(w.lastText(), /служебный бот/);
  await w.press("pub", 1);
  assert.equal(w.products().length, 0);
});

test("альбом с подписью → публикация → продано → цена → удаление", async () => {
  const w = makeWorld();
  await w.msg({ text: "/start" });
  assert.match(w.lastText(), /Как добавить работу/);

  await w.msg({ photo: [{ file_id: "s1" }, { file_id: "b1" }], media_group_id: "G", caption: "Серьги с камнем\n700" });
  await w.msg({ photo: [{ file_id: "s2" }, { file_id: "b2" }], media_group_id: "G" });
  const sends = w.tgCalls.filter((c) => c.method === "sendMessage" && /Проверь/.test(c.text));
  assert.equal(sends.length, 1, "по альбому одно сообщение-черновик");
  assert.match(w.lastText(), /Фото: 2/);
  const statusId = w.tgCalls.findLast((c) => /Проверь/.test(c.text || "")).message_id || 102;

  await w.press("cat", statusId);
  await w.press("dcat:1", statusId); // Серьги
  await w.press("pub", statusId);
  let [p] = w.products();
  assert.equal(p.title, "Серьги с камнем");
  assert.equal(p.price, 700);
  assert.equal(p.category, "Серьги");
  assert.deepEqual(p.photos, [`images/${p.id}-1.jpg`, `images/${p.id}-2.jpg`]);
  assert.ok(w.tree().has(`docs/images/${p.id}-1.jpg`));
  assert.match(w.head().message, /Добавлено/);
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

  await w.msg({ text: "📋 Мои работы" });
  assert.match(w.lastText(), /Работы на сайте: 1/);

  await w.press(`del:${p.id}`, 500);
  await w.press(`delok:${p.id}`, 500);
  assert.equal(w.products().length, 0);
  assert.ok(!w.tree().has(`docs/images/${p.id}-1.jpg`), "фото удалены из репо");
});

test("фото без подписи, потом текст; отмена", async () => {
  const w = makeWorld();
  await w.msg({ photo: [{ file_id: "a" }] });
  assert.match(w.lastText(), /название и цену/);
  await w.msg({ text: "Кольцо 925 3 500" });
  assert.match(w.lastText(), /Кольцо 925/);
  assert.match(w.lastText(), /3\s500 ₽/);
  assert.match(w.lastText(), /Категория: Кольца/);
  await w.msg({ text: "/cancel" });
  await w.press("pub", 999);
  assert.equal(w.products().length, 0);
  await w.msg({ text: "привет" });
  assert.match(w.lastText(), /сначала пришли её фото/);
});
