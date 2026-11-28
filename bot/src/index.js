import { Buffer } from "node:buffer";

// ───────────── Тексты и кнопки ─────────────

const CATEGORIES = ["Кольца", "Серьги", "Подвески", "Браслеты", "Другое"];
const BTN_HELP = "➕ Как добавить";
const BTN_LIST = "📋 Мои работы";
const MAIN_KB = { keyboard: [[{ text: BTN_HELP }, { text: BTN_LIST }]], resize_keyboard: true, is_persistent: true };
const PAGE_SIZE = 8;
const DRAFT_TTL_MS = 30 * 60 * 1000;

const HELP = `<b>Как добавить работу</b>

1. Отправь сюда фото (можно несколько сразу).
2. В подписи к фото или следующим сообщением напиши название и цену:
<code>Серьги с камнем
700</code>
   Можно добавить описание с новой строки.
3. Нажми <b>✅ Опубликовать</b>. Через минуту работа появится на сайте.

<b>Продано, удалить, поменять цену</b> — кнопка «${BTN_LIST}».
Передумал добавлять — /cancel`;

// ───────────── Вспомогательное ─────────────

const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const fmtPrice = (env, p) => (p == null ? "по запросу" : `${Number(p).toLocaleString("ru-RU")} ${env.CURRENCY || "₽"}`);
const owners = (env) => String(env.OWNER_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
const siteDir = (env) => (env.SITE_DIR ? env.SITE_DIR.replace(/\/+$/, "") + "/" : "");
const siteUrl = (env) => (env.SITE_URL || "").replace(/\/?$/, "/");

const CUR = String.raw`(?:₽|р\.?|руб\.?|рублей|rub|грн\.?|uah|\$|€)?`;
const NUM = String.raw`(\d{1,3}(?:[  ]\d{3})+|\d+)`;
const PRICE_LINE = new RegExp(String.raw`^(?:цена[:\s]*)?${NUM}\s*${CUR}$`, "i");
const PRICE_TAIL = new RegExp(String.raw`^(.*?\S)[\s,–—:-]+${NUM}\s*${CUR}$`, "i");
const toNum = (s) => parseInt(s.replace(/\D/g, ""), 10);

export function parsePrice(text) {
  const t = String(text).trim();
  if (/^(договорная|по запросу|цена договорная|-)$/i.test(t)) return { price: null };
  const m = t.match(PRICE_LINE);
  return m ? { price: toNum(m[1]) } : null;
}

export function parseCaption(text) {
  const lines = String(text || "").split("\n").map((l) => l.trim()).filter(Boolean);
  let price = null, priceFound = false;
  const rest = [];
  for (const line of lines) {
    if (!priceFound) {
      const p = parsePrice(line);
      if (p) { price = p.price; priceFound = true; continue; }
      const m = line.match(PRICE_TAIL);
      if (m && rest.length === 0) { rest.push(m[1]); price = toNum(m[2]); priceFound = true; continue; }
    }
    rest.push(line);
  }
  const title = (rest.shift() || "").slice(0, 80);
  return { title, price, description: rest.join("\n").slice(0, 600) };
}

export function guessCategory(text) {
  const t = String(text).toLowerCase();
  if (/кольц|перст|печатк/.test(t)) return "Кольца";
  if (/серьг|серёж|сереж|пусет|кафф|гвозд/.test(t)) return "Серьги";
  if (/подвес|кулон|медальон|колье|цепоч|чокер/.test(t)) return "Подвески";
  if (/браслет/.test(t)) return "Браслеты";
  return "Другое";
}

// ───────────── Telegram ─────────────

async function tg(env, method, payload) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await r.json();
  if (!data.ok) {
    if (/message is not modified/.test(data.description)) return null;
    throw new Error(`Telegram ${method}: ${data.description}`);
  }
  return data.result;
}

const send = (env, chat_id, text, reply_markup) =>
  tg(env, "sendMessage", { chat_id, text, parse_mode: "HTML", disable_web_page_preview: true, ...(reply_markup && { reply_markup }) });

async function edit(env, chat_id, message_id, text, reply_markup) {
  try {
    return await tg(env, "editMessageText", { chat_id, message_id, text, parse_mode: "HTML", disable_web_page_preview: true, ...(reply_markup && { reply_markup }) });
  } catch {
    return send(env, chat_id, text, reply_markup); // сообщение слишком старое или удалено
  }
}

const del = (env, chat_id, message_id) => tg(env, "deleteMessage", { chat_id, message_id }).catch(() => {});

async function downloadPhoto(env, file_id) {
  const f = await tg(env, "getFile", { file_id });
  const r = await fetch(`https://api.telegram.org/file/bot${env.BOT_TOKEN}/${f.file_path}`);
  if (!r.ok) throw new Error("не удалось скачать фото из Telegram");
  return Buffer.from(await r.arrayBuffer()).toString("base64");
}

// ───────────── GitHub: всё изменение — одним коммитом ─────────────

async function gh(env, method, path, body, accept = "application/vnd.github+json") {
  const r = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env.GITHUB_TOKEN}`,
      accept,
      "user-agent": "silver-mood-bot",
      "x-github-api-version": "2022-11-28",
      ...(body && { "content-type": "application/json" }),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) {
    const err = new Error(`GitHub ${method} ${path}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    err.status = r.status;
    throw err;
  }
  return accept.includes("raw") ? r.text() : r.json();
}

async function loadProducts(env, ref) {
  const raw = await gh(env, "GET", `/contents/${siteDir(env)}data/products.json?ref=${ref}`, null, "application/vnd.github.raw+json");
  const data = JSON.parse(raw);
  return Array.isArray(data) ? data : data.products || [];
}

/**
 * mutate(products) должна вернуть { products, files?: [{path, base64}], remove?: [path], message }
 * path — относительно папки сайта (например "images/abc-1.jpg").
 */
async function commit(env, mutate, attempt = 0) {
  const branch = env.GITHUB_BRANCH || "main";
  const ref = await gh(env, "GET", `/git/ref/heads/${branch}`);
  const head = ref.object.sha;
  const headCommit = await gh(env, "GET", `/git/commits/${head}`);
  const current = await loadProducts(env, head);
  const change = await mutate(current);

  const tree = [];
  for (const f of change.files || []) {
    const blob = await gh(env, "POST", "/git/blobs", { content: f.base64, encoding: "base64" });
    tree.push({ path: siteDir(env) + f.path, mode: "100644", type: "blob", sha: blob.sha });
  }
  for (const p of change.remove || []) tree.push({ path: siteDir(env) + p, mode: "100644", type: "blob", sha: null });
  tree.push({
    path: `${siteDir(env)}data/products.json`, mode: "100644", type: "blob",
    content: JSON.stringify({ products: change.products }, null, 2) + "\n",
  });

  const newTree = await gh(env, "POST", "/git/trees", { base_tree: headCommit.tree.sha, tree });
  const newCommit = await gh(env, "POST", "/git/commits", { message: change.message, tree: newTree.sha, parents: [head] });
  try {
    await gh(env, "PATCH", `/git/refs/heads/${branch}`, { sha: newCommit.sha });
  } catch (e) {
    if (e.status === 422 && attempt < 2) return commit(env, mutate, attempt + 1); // кто-то закоммитил параллельно
    throw e;
  }
  return change;
}

// ───────────── Хранилище черновиков (D1) ─────────────

const schemaReady = new WeakSet();
async function ensureSchema(env) {
  if (schemaReady.has(env.DB)) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS drafts (
      chat_id INTEGER PRIMARY KEY, photos TEXT NOT NULL DEFAULT '[]', caption TEXT,
      category TEXT, status_msg INTEGER, media_group TEXT, updated_at INTEGER)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS pending (chat_id INTEGER PRIMARY KEY, action TEXT, product_id TEXT, msg_id INTEGER)`),
  ]);
  schemaReady.add(env.DB);
}

async function getDraft(env, chat_id) {
  const row = await env.DB.prepare("SELECT * FROM drafts WHERE chat_id = ?").bind(chat_id).first();
  return row && { ...row, photos: JSON.parse(row.photos) };
}
const saveDraft = (env, d) =>
  env.DB.prepare(`INSERT OR REPLACE INTO drafts (chat_id, photos, caption, category, status_msg, media_group, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(d.chat_id, JSON.stringify(d.photos), d.caption ?? null, d.category ?? null, d.status_msg ?? null, d.media_group ?? null, Date.now())
    .run();
const dropDraft = (env, chat_id) => env.DB.prepare("DELETE FROM drafts WHERE chat_id = ?").bind(chat_id).run();

const getPending = (env, chat_id) => env.DB.prepare("SELECT * FROM pending WHERE chat_id = ?").bind(chat_id).first();
const setPending = (env, chat_id, action, product_id, msg_id) =>
  env.DB.prepare("INSERT OR REPLACE INTO pending (chat_id, action, product_id, msg_id) VALUES (?, ?, ?, ?)").bind(chat_id, action, product_id, msg_id ?? null).run();
const dropPending = (env, chat_id) => env.DB.prepare("DELETE FROM pending WHERE chat_id = ?").bind(chat_id).run();

// ───────────── Черновик новой работы ─────────────

function draftView(env, d) {
  const c = d.caption ? parseCaption(d.caption) : null;
  const n = d.photos.length;
  if (!c?.title) {
    return {
      text: `📸 Фото получено: ${n}\n\nТеперь напиши <b>название и цену</b> одним сообщением, например:\n<code>Серьги с камнем\n700</code>`,
      kb: { inline_keyboard: [[{ text: "✖ Отмена", callback_data: "cancel" }]] },
    };
  }
  const cat = d.category || guessCategory(c.title + " " + c.description);
  return {
    text:
      `📝 <b>Проверь перед публикацией</b>\n\n` +
      `<b>${esc(c.title)}</b>\nЦена: ${fmtPrice(env, c.price)}\nКатегория: ${cat}\nФото: ${n}` +
      (c.description ? `\nОписание: ${esc(c.description)}` : "") +
      `\n\n<i>Можно дослать фото или новым сообщением исправить название и цену.</i>`,
    kb: {
      inline_keyboard: [
        [{ text: "✅ Опубликовать", callback_data: "pub" }],
        [{ text: "📂 Категория", callback_data: "cat" }, { text: "✖ Отмена", callback_data: "cancel" }],
      ],
    },
  };
}

async function showDraft(env, d, { editInPlace }) {
  const v = draftView(env, d);
  if (editInPlace && d.status_msg) {
    const m = await edit(env, d.chat_id, d.status_msg, v.text, v.kb);
    if (m?.message_id) d.status_msg = m.message_id;
  } else {
    if (d.status_msg) await del(env, d.chat_id, d.status_msg);
    const m = await send(env, d.chat_id, v.text, v.kb);
    d.status_msg = m.message_id;
  }
  await saveDraft(env, d);
}

async function onPhoto(env, msg) {
  const chat_id = msg.chat.id;
  const file_id = msg.photo[msg.photo.length - 1].file_id; // самое большое
  const group = msg.media_group_id || null;
  let d = await getDraft(env, chat_id);

  const sameAlbum = d && group && d.media_group === group;
  const stale = d && Date.now() - d.updated_at > DRAFT_TTL_MS;
  const newItemWithCaption = d && !sameAlbum && msg.caption && d.caption && parseCaption(d.caption).title;
  if (d && (stale || newItemWithCaption)) {
    if (d.status_msg) await edit(env, chat_id, d.status_msg, "✖ Черновик отменён — начата новая работа.");
    d = null;
  }
  d ||= { chat_id, photos: [], caption: null, category: null, status_msg: null };

  if (d.photos.length >= 10) return send(env, chat_id, "Максимум 10 фото на одну работу.");
  d.photos.push(file_id);
  if (msg.caption) d.caption = msg.caption;
  const editInPlace = Boolean(sameAlbum);
  d.media_group = group;
  await showDraft(env, d, { editInPlace });
}

async function publish(env, chat_id, cbMsgId) {
  const d = await getDraft(env, chat_id);
  if (!d || !d.photos.length) return edit(env, chat_id, cbMsgId, "Черновик не найден — пришли фото заново.");
  const c = parseCaption(d.caption);
  if (!c.title) return showDraft(env, d, { editInPlace: true });

  await edit(env, chat_id, d.status_msg || cbMsgId, "⏳ Публикую…");
  const id = Date.now().toString(36);
  const files = [];
  for (let i = 0; i < d.photos.length; i++) {
    files.push({ path: `images/${id}-${i + 1}.jpg`, base64: await downloadPhoto(env, d.photos[i]) });
  }
  const product = {
    id,
    title: c.title,
    price: c.price,
    category: d.category || guessCategory(c.title + " " + c.description),
    description: c.description,
    photos: files.map((f) => f.path),
    sold: false,
    createdAt: Date.now(),
  };
  await commit(env, (products) => ({
    products: [product, ...products],
    files,
    message: `Добавлено: ${product.title}`,
  }));
  await dropDraft(env, chat_id);
  const v = productView(env, product, "✅ <b>Опубликовано!</b> На сайте появится примерно через минуту.\n\n");
  await edit(env, chat_id, d.status_msg || cbMsgId, v.text, v.kb);
}

// ───────────── Управление опубликованными ─────────────

function productView(env, p, prefix = "") {
  const link = siteUrl(env) !== "/" ? `\n<a href="${siteUrl(env)}#p-${p.id}">Открыть на сайте</a>` : "";
  return {
    text:
      prefix +
      `<b>${esc(p.title)}</b>\nЦена: ${fmtPrice(env, p.price)}\nКатегория: ${esc(p.category)}\n` +
      `Статус: ${p.sold ? "⚪ продано" : "🟢 в наличии"}${link}`,
    kb: {
      inline_keyboard: [
        [{ text: p.sold ? "↩️ Снова в наличии" : "🏷 Продано", callback_data: `sold:${p.id}` }],
        [{ text: "💰 Цена", callback_data: `price:${p.id}` }, { text: "✏️ Название", callback_data: `title:${p.id}` }],
        [{ text: "📂 Категория", callback_data: `pcat:${p.id}` }, { text: "🗑 Удалить", callback_data: `del:${p.id}` }],
        [{ text: "« Все работы", callback_data: "list:0" }],
      ],
    },
  };
}

async function currentProducts(env) {
  const ref = await gh(env, "GET", `/git/ref/heads/${env.GITHUB_BRANCH || "main"}`);
  return loadProducts(env, ref.object.sha);
}

async function showList(env, chat_id, page, msgId) {
  const products = (await currentProducts(env)).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  if (!products.length) {
    const t = "На сайте пока нет работ. Пришли фото, чтобы добавить первую 📸";
    return msgId ? edit(env, chat_id, msgId, t) : send(env, chat_id, t, MAIN_KB);
  }
  const pages = Math.ceil(products.length / PAGE_SIZE);
  page = Math.min(Math.max(0, page), pages - 1);
  const rows = products.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((p) => [
    { text: `${p.sold ? "⚪" : "🟢"} ${p.title} — ${fmtPrice(env, p.price)}`.slice(0, 60), callback_data: `p:${p.id}` },
  ]);
  if (pages > 1) {
    rows.push([
      { text: "‹", callback_data: `list:${page - 1}` },
      { text: `${page + 1} / ${pages}`, callback_data: `list:${page}` },
      { text: "›", callback_data: `list:${page + 1}` },
    ]);
  }
  const text = `<b>Работы на сайте: ${products.length}</b>\n🟢 в наличии · ⚪ продано\n\nНажми на работу, чтобы изменить или удалить её.`;
  const kb = { inline_keyboard: rows };
  return msgId ? edit(env, chat_id, msgId, text, kb) : send(env, chat_id, text, kb);
}

async function updateProduct(env, id, fn, message) {
  let updated = null;
  await commit(env, (products) => {
    const p = products.find((x) => x.id === id);
    if (!p) throw new Error("работа не найдена — возможно, её уже удалили");
    fn(p);
    updated = p;
    return { products, message: `${message}: ${p.title}` };
  });
  return updated;
}

const SAVED = "✅ Сохранено. На сайте обновится примерно через минуту.\n\n";

async function onCallback(env, cb) {
  const chat_id = cb.message.chat.id;
  const mid = cb.message.message_id;
  const [action, id, extra] = cb.data.split(":");
  const answer = (text) => tg(env, "answerCallbackQuery", { callback_query_id: cb.id, ...(text && { text }) }).catch(() => {});

  switch (action) {
    case "pub":
      await answer("Публикую…");
      return publish(env, chat_id, mid);

    case "cancel": {
      await answer();
      await dropDraft(env, chat_id);
      return edit(env, chat_id, mid, "✖ Черновик отменён.");
    }

    case "cat": {
      await answer();
      const kb = { inline_keyboard: CATEGORIES.map((c, i) => [{ text: c, callback_data: `dcat:${i}` }]) };
      return edit(env, chat_id, mid, "Выбери категорию:", kb);
    }

    case "dcat": {
      await answer();
      const d = await getDraft(env, chat_id);
      if (!d) return edit(env, chat_id, mid, "Черновик не найден — пришли фото заново.");
      d.category = CATEGORIES[+id] || "Другое";
      d.status_msg = mid;
      return showDraft(env, d, { editInPlace: true });
    }

    case "list":
      await answer();
      return showList(env, chat_id, +id || 0, mid);

    case "p": {
      await answer();
      const p = (await currentProducts(env)).find((x) => x.id === id);
      if (!p) return showList(env, chat_id, 0, mid);
      const v = productView(env, p);
      return edit(env, chat_id, mid, v.text, v.kb);
    }

    case "sold": {
      await answer("Сохраняю…");
      const p = await updateProduct(env, id, (p) => (p.sold = !p.sold), "Статус");
      const v = productView(env, p, SAVED);
      return edit(env, chat_id, mid, v.text, v.kb);
    }

    case "price":
    case "title": {
      await answer();
      await setPending(env, chat_id, action, id, mid);
      return send(env, chat_id,
        action === "price"
          ? "Напиши новую цену числом, например <code>1500</code>.\nИли «договорная». Передумал — /cancel"
          : "Напиши новое название. Передумал — /cancel");
    }

    case "pcat": {
      await answer();
      const kb = { inline_keyboard: CATEGORIES.map((c, i) => [{ text: c, callback_data: `pcs:${id}:${i}` }]) };
      return edit(env, chat_id, mid, "Выбери категорию:", kb);
    }

    case "pcs": {
      await answer("Сохраняю…");
      const p = await updateProduct(env, id, (p) => (p.category = CATEGORIES[+extra] || "Другое"), "Категория");
      const v = productView(env, p, SAVED);
      return edit(env, chat_id, mid, v.text, v.kb);
    }

    case "del": {
      await answer();
      return edit(env, chat_id, mid, "Точно удалить эту работу с сайта? Фото тоже удалятся.", {
        inline_keyboard: [[{ text: "🗑 Да, удалить", callback_data: `delok:${id}` }, { text: "Нет", callback_data: `p:${id}` }]],
      });
    }

    case "delok": {
      await answer("Удаляю…");
      let title = "";
      await commit(env, (products) => {
        const p = products.find((x) => x.id === id);
        if (!p) throw new Error("работа не найдена — возможно, её уже удалили");
        title = p.title;
        return {
          products: products.filter((x) => x.id !== id),
          remove: (p.photos || []).filter((f) => f.startsWith("images/")),
          message: `Удалено: ${p.title}`,
        };
      });
      return edit(env, chat_id, mid, `🗑 «${esc(title)}» удалено с сайта.`, { inline_keyboard: [[{ text: "« Все работы", callback_data: "list:0" }]] });
    }

    default:
      return answer();
  }
}

async function onText(env, msg) {
  const chat_id = msg.chat.id;
  const text = msg.text.trim();

  if (/^\/(start|help)/.test(text) || text === BTN_HELP) {
    await dropPending(env, chat_id);
    return send(env, chat_id, HELP, MAIN_KB);
  }
  if (/^\/list/.test(text) || text === BTN_LIST) {
    await dropPending(env, chat_id);
    return showList(env, chat_id, 0);
  }
  if (/^\/cancel/.test(text) || /^отмена$/i.test(text)) {
    const d = await getDraft(env, chat_id);
    if (d?.status_msg) await edit(env, chat_id, d.status_msg, "✖ Черновик отменён.");
    await dropDraft(env, chat_id);
    await dropPending(env, chat_id);
    return send(env, chat_id, "Отменено 👌", MAIN_KB);
  }

  const pending = await getPending(env, chat_id);
  if (pending) {
    if (pending.action === "price") {
      const p = parsePrice(text);
      if (!p) return send(env, chat_id, "Не понял цену 🤔 Напиши просто число, например <code>1500</code>, или /cancel");
      await dropPending(env, chat_id);
      const upd = await updateProduct(env, pending.product_id, (x) => (x.price = p.price), "Цена");
      const v = productView(env, upd, SAVED);
      return send(env, chat_id, v.text, v.kb);
    }
    if (pending.action === "title") {
      await dropPending(env, chat_id);
      const upd = await updateProduct(env, pending.product_id, (x) => (x.title = text.slice(0, 80)), "Название");
      const v = productView(env, upd, SAVED);
      return send(env, chat_id, v.text, v.kb);
    }
  }

  const d = await getDraft(env, chat_id);
  if (d && d.photos.length && Date.now() - d.updated_at < DRAFT_TTL_MS * 4) {
    d.caption = text;
    d.media_group = null;
    return showDraft(env, d, { editInPlace: false });
  }
  return send(env, chat_id, "Чтобы добавить работу, сначала пришли её фото 📸\nПодробнее — «" + BTN_HELP + "».", MAIN_KB);
}

async function handleUpdate(env, update) {
  const from = update.message?.from || update.callback_query?.from;
  if (!from) return;
  const chat_id = update.message?.chat.id || update.callback_query?.message?.chat.id;

  if (!owners(env).includes(String(from.id))) {
    if (update.callback_query) return tg(env, "answerCallbackQuery", { callback_query_id: update.callback_query.id, text: "Нет доступа" });
    if (update.message?.chat.type !== "private") return;
    const site = siteUrl(env) !== "/" ? `\n\nВсе украшения — на сайте: ${siteUrl(env)}` : "";
    return send(env, chat_id, `Здравствуйте! Это служебный бот мастерской.${site}`);
  }

  await ensureSchema(env);
  try {
    if (update.callback_query) return await onCallback(env, update.callback_query);
    const msg = update.message;
    if (msg.photo) return await onPhoto(env, msg);
    if (msg.document?.mime_type?.startsWith("image/"))
      return await send(env, chat_id, "Пришли, пожалуйста, как <b>фото</b>, а не файлом: так оно сожмётся и сайт будет быстрее открываться.");
    if (msg.text) return await onText(env, msg);
    return await send(env, chat_id, "Я понимаю только фото и текст 🙂", MAIN_KB);
  } catch (e) {
    console.error(e);
    await send(env, chat_id, `⚠️ Не получилось: ${esc(e.message)}\nПопробуй ещё раз через минуту. Если повторяется — напиши Артёму.`).catch(() => {});
  }
}

// ───────────── HTTP ─────────────

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/webhook" && request.method === "POST") {
      if (request.headers.get("x-telegram-bot-api-secret-token") !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      await handleUpdate(env, await request.json());
      return new Response("ok"); // всегда 200, чтобы Telegram не повторял апдейт
    }

    // Одноразовая настройка: открыть в браузере https://<воркер>/setup?key=<WEBHOOK_SECRET>
    if (url.pathname === "/setup") {
      if (url.searchParams.get("key") !== env.WEBHOOK_SECRET) return new Response("forbidden", { status: 403 });
      const res = {
        webhook: await tg(env, "setWebhook", {
          url: `${url.origin}/webhook`,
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
      };
      return Response.json(res);
    }

    return new Response("Silver Mood bot is running");
  },
};
