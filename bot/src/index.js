import { handleUpdate, tg } from "./core.js";
import { createStore, ensureSchema } from "./store.js";

const SITE_NAME = "Silver Mood";
const SITE_DESCRIPTION = "Украшения из серебра ручной работы. Выберите работу и напишите мастеру в Telegram.";

const escAttr = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fmtPrice = (env, p) => (p == null ? "цена по запросу" : `${Number(p).toLocaleString("ru-RU")} ${env.CURRENCY || "₽"}`);

async function serveImage(request, env, ctx, key) {
  const cache = globalThis.caches?.default;
  const hit = cache && (await cache.match(request));
  if (hit) return hit;
  const { value, metadata } = await env.IMAGES.getWithMetadata(key, { type: "arrayBuffer" });
  if (!value) return new Response("not found", { status: 404 });
  const res = new Response(value, {
    headers: { "content-type": metadata?.type || "image/jpeg", "cache-control": "public, max-age=31536000, immutable" },
  });
  if (cache) ctx.waitUntil(cache.put(request, res.clone()));
  return res;
}

// Главная страница: подставляем Open Graph, чтобы ссылки в Telegram приходили карточкой с фото.
async function serveIndex(request, env, url) {
  const asset = await env.ASSETS.fetch(request);
  if (!asset.ok || !(asset.headers.get("content-type") || "").includes("text/html")) return asset;
  let html = await asset.text();

  const siteName = env.SITE_NAME || SITE_NAME;
  const origin = siteRoot(env, url);
  let title = siteName;
  let description = env.SITE_DESCRIPTION || SITE_DESCRIPTION;
  let image = `${origin}apple-touch-icon.png`;
  let pageUrl = origin;
  let type = "website";

  try {
    await ensureSchema(env);
    const store = createStore(env);
    const id = url.searchParams.get("p");
    const product = id ? await store.getProduct(id).catch(() => null) : null;
    if (product) {
      title = `${product.title} — ${product.sold ? "продано" : fmtPrice(env, product.price)}`;
      description = product.description || `${product.category || "Украшение"} из серебра, ручная работа. ${siteName}.`;
      if (product.photos[0]) image = origin + product.photos[0];
      pageUrl = `${origin}?p=${encodeURIComponent(product.id)}`;
      type = "product";
    } else {
      const [latest] = await store.listProducts();
      if (latest?.photos[0]) image = origin + latest.photos[0];
    }
  } catch (e) {
    console.error("og", e); // без превью сайт всё равно должен открыться
  }

  const tags = [
    ["og:site_name", siteName], ["og:type", type], ["og:title", title], ["og:description", description],
    ["og:url", pageUrl], ["og:image", image], ["og:locale", "ru_RU"],
  ].map(([p, c]) => `<meta property="${p}" content="${escAttr(c)}">`);
  tags.push(`<meta name="twitter:card" content="summary_large_image">`);
  html = html
    .replace(/<title>[^<]*<\/title>/, `<title>${escAttr(type === "product" ? `${title} · ${siteName}` : document_title(html))}</title>`)
    .replace(/<meta name="description"[^>]*>/, `<meta name="description" content="${escAttr(description)}">`)
    .replace("</head>", `  ${tags.join("\n  ")}\n</head>`);

  const headers = new Headers(asset.headers);
  headers.set("cache-control", "no-cache");
  headers.delete("content-length");
  headers.delete("etag");
  return new Response(html, { status: 200, headers });
}
const document_title = (html) => (html.match(/<title>([^<]*)<\/title>/) || [, SITE_NAME])[1];
const siteRoot = (env, url) => (env.SITE_URL || url.origin).replace(/\/?$/, "/");

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const base = { ...env, SITE_URL: siteRoot(env, url) };

    if (url.pathname === "/webhook" && request.method === "POST") {
      if (request.headers.get("x-telegram-bot-api-secret-token") !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      await ensureSchema(env);
      await handleUpdate({ ...base, store: createStore(env) }, await request.json());
      return new Response("ok"); // всегда 200, чтобы Telegram не повторял апдейт
    }

    if (url.pathname === "/api/products") {
      await ensureSchema(env);
      return Response.json({ products: await createStore(env).listProducts() }, { headers: { "cache-control": "no-store" } });
    }

    if (url.pathname.startsWith("/img/")) {
      return serveImage(request, env, ctx, decodeURIComponent(url.pathname.slice(5)));
    }

    // Одноразовая настройка: https://<воркер>/setup?key=<WEBHOOK_SECRET>
    if (url.pathname === "/setup") {
      if (url.searchParams.get("key") !== env.WEBHOOK_SECRET) return new Response("forbidden", { status: 403 });
      await ensureSchema(env);
      return Response.json({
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
            { command: "backup", description: "Резервная копия всех работ" },
            { command: "cancel", description: "Отменить" },
          ],
        }),
        bot: await tg(env, "getMe", {}),
      });
    }

    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      return serveIndex(request, env, url);
    }

    return env.ASSETS ? env.ASSETS.fetch(request) : new Response("not found", { status: 404 });
  },
};
