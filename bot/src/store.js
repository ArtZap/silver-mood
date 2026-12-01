// Хранилище на Cloudflare: D1 (работы, черновики) + KV (фото).
// Схема таблиц совпадает с первой версией — существующие данные подхватываются как есть.

const schemaReady = new WeakSet();
export async function ensureSchema(env) {
  if (schemaReady.has(env.DB)) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS drafts (
      chat_id INTEGER PRIMARY KEY, photos TEXT NOT NULL DEFAULT '[]', caption TEXT,
      category TEXT, status_msg INTEGER, media_group TEXT, updated_at INTEGER)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS pending (chat_id INTEGER PRIMARY KEY, action TEXT, product_id TEXT, msg_id INTEGER)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, price INTEGER, category TEXT, description TEXT,
      photos TEXT NOT NULL DEFAULT '[]', sold INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`),
  ]);
  schemaReady.add(env.DB);
}

const toProduct = (r) => ({
  id: r.id,
  title: r.title,
  price: r.price,
  category: r.category,
  description: r.description || "",
  photos: JSON.parse(r.photos || "[]").map((k) => `img/${k}`),
  sold: Boolean(r.sold),
  createdAt: r.created_at,
});
const keyOf = (path) => path.replace(/^img\//, "");
const NOT_FOUND = "работа не найдена — возможно, её уже удалили";

export function createStore(env) {
  const db = env.DB;
  const getProduct = async (id) => {
    const r = await db.prepare("SELECT * FROM products WHERE id = ?").bind(id).first();
    if (!r) throw new Error(NOT_FOUND);
    return toProduct(r);
  };
  return {
    async getDraft(chatId) {
      const r = await db.prepare("SELECT * FROM drafts WHERE chat_id = ?").bind(chatId).first();
      return r && { ...r, photos: JSON.parse(r.photos) };
    },
    async saveDraft(d) {
      await db.prepare(`INSERT OR REPLACE INTO drafts (chat_id, photos, caption, category, status_msg, media_group, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .bind(d.chat_id, JSON.stringify(d.photos), d.caption ?? null, d.category ?? null, d.status_msg ?? null, d.media_group ?? null, Date.now())
        .run();
    },
    async dropDraft(chatId) { await db.prepare("DELETE FROM drafts WHERE chat_id = ?").bind(chatId).run(); },
    async getPending(chatId) { return db.prepare("SELECT * FROM pending WHERE chat_id = ?").bind(chatId).first(); },
    async setPending(chatId, action, productId) {
      await db.prepare("INSERT OR REPLACE INTO pending (chat_id, action, product_id) VALUES (?, ?, ?)").bind(chatId, action, productId).run();
    },
    async dropPending(chatId) { await db.prepare("DELETE FROM pending WHERE chat_id = ?").bind(chatId).run(); },

    async listProducts() {
      const { results } = await db.prepare("SELECT * FROM products ORDER BY created_at DESC").all();
      return results.map(toProduct);
    },
    getProduct,
    async insertProduct(p) {
      await db.prepare("INSERT INTO products (id, title, price, category, description, photos, sold, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(p.id, p.title, p.price, p.category, p.description, JSON.stringify(p.photos.map(keyOf)), p.sold ? 1 : 0, p.createdAt)
        .run();
    },
    async updateProduct(id, patch) {
      await getProduct(id);
      const keys = ["title", "price", "category", "sold"].filter((k) => k in patch);
      const vals = keys.map((k) => (k === "sold" ? (patch[k] ? 1 : 0) : patch[k]));
      await db.prepare(`UPDATE products SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).bind(...vals, id).run();
      return getProduct(id);
    },
    async deleteProduct(id) {
      const p = await getProduct(id);
      for (const path of p.photos) await env.IMAGES.delete(keyOf(path));
      await db.prepare("DELETE FROM products WHERE id = ?").bind(id).run();
      return p.title;
    },
    async putImage(path, bytes) {
      await env.IMAGES.put(keyOf(path), bytes, { metadata: { type: "image/jpeg" } });
    },
  };
}
