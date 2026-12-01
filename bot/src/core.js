// Логика бота: черновики, публикация, управление работами.
// env: BOT_TOKEN, OWNER_IDS, CURRENCY, SITE_URL и env.store (хранилище работ и черновиков)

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
3. Нажми <b>✅ Опубликовать</b> — работа сразу появится на сайте.

<b>Продано, удалить, поменять цену, ссылка на работу</b> — кнопка «${BTN_LIST}».
<b>Резервная копия</b> — /backup
Передумал добавлять — /cancel`;

// ───────────── Вспомогательное ─────────────

const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const fmtPrice = (env, p) => (p == null ? "по запросу" : `${Number(p).toLocaleString("ru-RU")} ${env.CURRENCY || "₽"}`);
const owners = (env) => String(env.OWNER_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
const siteUrl = (env) => (env.SITE_URL || "").replace(/\/?$/, "/");
const productUrl = (env, id) => `${siteUrl(env)}?p=${encodeURIComponent(id)}`;

const CUR = String.raw`(?:₽|р\.?|руб\.?|рублей|rub|грн\.?|uah|\$|€)?`;
const NUM = String.raw`(\d{1,3}(?:[  ]\d{3})+|\d+)`;
const PRICE_LINE = new RegExp(String.raw`^(?:цена[:\s]*)?${NUM}\s*${CUR}$`, "i");
const PRICE_TAIL = new RegExp(String.raw`^(.*?\S)[\s,–—:-]+${NUM}\s*${CUR}$`, "i");
const toNum = (s) => parseInt(s.replace(/\D/g, ""), 10);

function parsePrice(text) {
  const t = String(text).trim();
  if (/^(договорная|по запросу|цена договорная|-)$/i.test(t)) return { price: null };
  const m = t.match(PRICE_LINE);
  return m ? { price: toNum(m[1]) } : null;
}

function parseCaption(text) {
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

function guessCategory(text) {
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
  return new Uint8Array(await r.arrayBuffer());
}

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
  await env.store.saveDraft(d);
}

async function onPhoto(env, msg) {
  const chat_id = msg.chat.id;
  const file_id = msg.photo[msg.photo.length - 1].file_id; // самое большое
  const group = msg.media_group_id || null;
  let d = await env.store.getDraft(chat_id);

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
  const d = await env.store.getDraft(chat_id);
  if (!d || !d.photos.length) return edit(env, chat_id, cbMsgId, "Черновик не найден — пришли фото заново.");
  const c = parseCaption(d.caption);
  if (!c.title) return showDraft(env, d, { editInPlace: true });

  await edit(env, chat_id, d.status_msg || cbMsgId, "⏳ Публикую…");
  const id = Date.now().toString(36);
  const photos = [];
  for (let i = 0; i < d.photos.length; i++) {
    const path = `img/${id}-${i + 1}.jpg`;
    await env.store.putImage(path, await downloadPhoto(env, d.photos[i]));
    photos.push(path);
  }
  const product = {
    id,
    title: c.title,
    price: c.price,
    category: d.category || guessCategory(c.title + " " + c.description),
    description: c.description,
    photos,
    sold: false,
    createdAt: Date.now(),
  };
  await env.store.insertProduct(product);
  await env.store.dropDraft(chat_id);
  const v = productView(env, product, "✅ <b>Опубликовано!</b> Обнови сайт — работа уже там.\n\n");
  await edit(env, chat_id, d.status_msg || cbMsgId, v.text, v.kb);
}

// ───────────── Управление опубликованными ─────────────

function productView(env, p, prefix = "") {
  const link = siteUrl(env) !== "/" ? `\n<a href="${productUrl(env, p.id)}">Открыть на сайте</a>` : "";
  return {
    text:
      prefix +
      `<b>${esc(p.title)}</b>\nЦена: ${fmtPrice(env, p.price)}\nКатегория: ${esc(p.category)}\n` +
      `Статус: ${p.sold ? "⚪ продано" : "🟢 в наличии"}${link}`,
    kb: {
      inline_keyboard: [
        [{ text: p.sold ? "↩️ Снова в наличии" : "🏷 Продано", callback_data: `sold:${p.id}` }],
        [{ text: "🔗 Ссылка для отправки", callback_data: `share:${p.id}` }],
        [{ text: "💰 Цена", callback_data: `price:${p.id}` }, { text: "✏️ Название", callback_data: `title:${p.id}` }],
        [{ text: "📂 Категория", callback_data: `pcat:${p.id}` }, { text: "🗑 Удалить", callback_data: `del:${p.id}` }],
        [{ text: "« Все работы", callback_data: "list:0" }],
      ],
    },
  };
}

async function showList(env, chat_id, page, msgId) {
  const products = await env.store.listProducts();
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

const SAVED = "✅ Сохранено, на сайте уже обновилось.\n\n";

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
      await env.store.dropDraft(chat_id);
      return edit(env, chat_id, mid, "✖ Черновик отменён.");
    }

    case "cat": {
      await answer();
      const kb = { inline_keyboard: CATEGORIES.map((c, i) => [{ text: c, callback_data: `dcat:${i}` }]) };
      return edit(env, chat_id, mid, "Выбери категорию:", kb);
    }

    case "dcat": {
      await answer();
      const d = await env.store.getDraft(chat_id);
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
      const p = await env.store.getProduct(id).catch(() => null);
      if (!p) return showList(env, chat_id, 0, mid);
      const v = productView(env, p);
      return edit(env, chat_id, mid, v.text, v.kb);
    }

    case "sold": {
      await answer("Сохраняю…");
      const cur = await env.store.getProduct(id);
      const p = await env.store.updateProduct(id, { sold: !cur.sold });
      const v = productView(env, p, SAVED);
      return edit(env, chat_id, mid, v.text, v.kb);
    }

    case "price":
    case "title": {
      await answer();
      await env.store.setPending(chat_id, action, id);
      return send(env, chat_id,
        action === "price"
          ? "Напиши новую цену числом, например <code>1500</code>.\nИли «договорная». Передумал — /cancel"
          : "Напиши новое название. Передумал — /cancel");
    }

    case "share": {
      await answer();
      const p = await env.store.getProduct(id);
      await send(env, chat_id, "Перешли это сообщение покупателю или скопируй ссылку 👇");
      // отдельным сообщением и с превью — Telegram покажет фото, название и цену
      return tg(env, "sendMessage", { chat_id, text: productUrl(env, p.id) });
    }

    case "pcat": {
      await answer();
      const kb = { inline_keyboard: CATEGORIES.map((c, i) => [{ text: c, callback_data: `pcs:${id}:${i}` }]) };
      return edit(env, chat_id, mid, "Выбери категорию:", kb);
    }

    case "pcs": {
      await answer("Сохраняю…");
      const p = await env.store.updateProduct(id, { category: CATEGORIES[+extra] || "Другое" });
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
      const title = await env.store.deleteProduct(id);
      return edit(env, chat_id, mid, `🗑 «${esc(title)}» удалено с сайта.`, { inline_keyboard: [[{ text: "« Все работы", callback_data: "list:0" }]] });
    }

    default:
      return answer();
  }
}

async function sendBackup(env, chat_id) {
  const products = await env.store.listProducts();
  const date = new Date().toISOString().slice(0, 10);
  const json = JSON.stringify({ exportedAt: new Date().toISOString(), site: siteUrl(env), products }, null, 2);
  const form = new FormData();
  form.append("chat_id", String(chat_id));
  form.append(
    "caption",
    `💾 Резервная копия: ${products.length} работ(ы) на ${date}.\n` +
      `Названия, цены, описания и статусы — в файле. Фото хранятся на сайте по ссылкам из файла (поле photos).`,
  );
  form.append("document", new Blob([json], { type: "application/json" }), `silver-mood-backup-${date}.json`);
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendDocument`, { method: "POST", body: form });
  const data = await r.json();
  if (!data.ok) throw new Error(`Telegram sendDocument: ${data.description}`);
}

async function onText(env, msg) {
  const chat_id = msg.chat.id;
  const text = msg.text.trim();

  if (/^\/(start|help)/.test(text) || text === BTN_HELP) {
    await env.store.dropPending(chat_id);
    return send(env, chat_id, HELP, MAIN_KB);
  }
  if (/^\/list/.test(text) || text === BTN_LIST) {
    await env.store.dropPending(chat_id);
    return showList(env, chat_id, 0);
  }
  if (/^\/backup/.test(text)) {
    await env.store.dropPending(chat_id);
    return sendBackup(env, chat_id);
  }
  if (/^\/cancel/.test(text) || /^отмена$/i.test(text)) {
    const d = await env.store.getDraft(chat_id);
    if (d?.status_msg) await edit(env, chat_id, d.status_msg, "✖ Черновик отменён.");
    await env.store.dropDraft(chat_id);
    await env.store.dropPending(chat_id);
    return send(env, chat_id, "Отменено 👌", MAIN_KB);
  }

  const pending = await env.store.getPending(chat_id);
  if (pending) {
    if (pending.action === "price") {
      const p = parsePrice(text);
      if (!p) return send(env, chat_id, "Не понял цену 🤔 Напиши просто число, например <code>1500</code>, или /cancel");
      await env.store.dropPending(chat_id);
      const upd = await env.store.updateProduct(pending.product_id, { price: p.price });
      const v = productView(env, upd, SAVED);
      return send(env, chat_id, v.text, v.kb);
    }
    if (pending.action === "title") {
      await env.store.dropPending(chat_id);
      const upd = await env.store.updateProduct(pending.product_id, { title: text.slice(0, 80) });
      const v = productView(env, upd, SAVED);
      return send(env, chat_id, v.text, v.kb);
    }
  }

  const d = await env.store.getDraft(chat_id);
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
    await send(env, chat_id, `⚠️ Не получилось: ${esc(e.message)}\nПопробуй ещё раз. Если повторяется — напиши Артёму.`).catch(() => {});
  }
}

export { handleUpdate, tg, parseCaption, parsePrice, guessCategory, productUrl };
