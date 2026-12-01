// Выгружает файлы сайта из docs/ в бакет Object Storage.
// Запуск из корня проекта: node scripts/upload-site.mjs
// Работы друга (data/products.json и img/) не трогает.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);
const { createS3 } = require(join(root, "yandex/function/src/s3.js"));

const envFile = join(root, "yandex/scripts/.env");
if (!existsSync(envFile)) { console.error("Нет yandex/scripts/.env — скопируй yandex/scripts/env.example и заполни."); process.exit(1); }
const env = Object.fromEntries(
  readFileSync(envFile, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
);
for (const k of ["S3_KEY_ID", "S3_SECRET", "SITE_BUCKET"]) if (!env[k]) { console.error(`В yandex/scripts/.env не заполнен ${k}`); process.exit(1); }

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon", ".json": "application/json; charset=utf-8" };

const s3 = createS3({ accessKeyId: env.S3_KEY_ID, secretAccessKey: env.S3_SECRET });
const docs = join(root, "docs");
const walk = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));

for (const file of walk(docs)) {
  const key = relative(docs, file).split("\\").join("/");
  if (key.startsWith("data/") || key.startsWith("img/") || key.startsWith(".")) continue;
  await s3.put(env.SITE_BUCKET, key, readFileSync(file), TYPES[extname(file)] || "application/octet-stream", "no-cache, max-age=0");
  console.log("✓", key);
}

if (!(await s3.get(env.SITE_BUCKET, "data/products.json"))) {
  await s3.put(env.SITE_BUCKET, "data/products.json", '{"products": []}', "application/json; charset=utf-8", "no-cache, max-age=0");
  console.log("✓ data/products.json (пустой каталог)");
}
console.log(`\nГотово: https://${env.SITE_BUCKET}.website.yandexcloud.net/`);
