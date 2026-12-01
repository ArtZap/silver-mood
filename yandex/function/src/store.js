// Хранилище: публичный бакет (сайт, data/products.json, img/*) + приватный бакет (черновики бота).
const { createS3 } = require("./s3");

const PRODUCTS = "data/products.json";

function createStore(env, fetchImpl) {
  const s3 = createS3({ accessKeyId: env.S3_KEY_ID, secretAccessKey: env.S3_SECRET, fetchImpl });
  const site = env.SITE_BUCKET;
  const priv = env.STATE_BUCKET;

  const getJson = async (bucket, key) => {
    const b = await s3.get(bucket, key);
    return b ? JSON.parse(b.toString("utf8")) : null;
  };
  const putJson = (bucket, key, obj, cache) =>
    s3.put(bucket, key, JSON.stringify(obj, null, 2), "application/json; charset=utf-8", cache);

  async function readProducts() {
    const data = await getJson(site, PRODUCTS);
    return (data && data.products) || [];
  }
  const writeProducts = (products) => putJson(site, PRODUCTS, { products }, "no-cache, max-age=0");

  return {
    // ── черновики и ожидания ввода (приватный бакет) ──
    async getDraft(chatId) { return getJson(priv, `drafts/${chatId}.json`); },
    async saveDraft(d) { await putJson(priv, `drafts/${d.chat_id}.json`, { ...d, updated_at: Date.now() }); },
    async dropDraft(chatId) { await s3.del(priv, `drafts/${chatId}.json`); },
    async getPending(chatId) { return getJson(priv, `pending/${chatId}.json`); },
    async setPending(chatId, action, productId) { await putJson(priv, `pending/${chatId}.json`, { action, product_id: productId }); },
    async dropPending(chatId) { await s3.del(priv, `pending/${chatId}.json`); },

    // ── работы (публичный бакет) ──
    async listProducts() {
      return (await readProducts()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    },
    async getProduct(id) {
      const p = (await readProducts()).find((x) => x.id === id);
      if (!p) throw new Error("работа не найдена — возможно, её уже удалили");
      return p;
    },
    async insertProduct(p) {
      const list = await readProducts();
      await writeProducts([p, ...list]);
    },
    async updateProduct(id, patch) {
      const list = await readProducts();
      const p = list.find((x) => x.id === id);
      if (!p) throw new Error("работа не найдена — возможно, её уже удалили");
      for (const k of ["title", "price", "category", "sold"]) if (k in patch) p[k] = patch[k];
      await writeProducts(list);
      return p;
    },
    async deleteProduct(id) {
      const list = await readProducts();
      const p = list.find((x) => x.id === id);
      if (!p) throw new Error("работа не найдена — возможно, её уже удалили");
      for (const photo of p.photos || []) if (photo.startsWith("img/")) await s3.del(site, photo);
      await writeProducts(list.filter((x) => x.id !== id));
      return p.title;
    },
    async putImage(path, bytes) {
      await s3.put(site, path, bytes, "image/jpeg", "public, max-age=31536000, immutable");
    },
    s3,
  };
}

module.exports = { createStore, PRODUCTS };
