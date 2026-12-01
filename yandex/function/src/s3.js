// Минимальный клиент Yandex Object Storage (S3 API, подпись AWS SigV4) без зависимостей.
const crypto = require("node:crypto");

const HOST = "storage.yandexcloud.net";
const REGION = "ru-central1";

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => crypto.createHmac("sha256", key).update(data).digest();
const encodeKey = (key) => key.split("/").map((s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())).join("/");

function createS3({ accessKeyId, secretAccessKey, fetchImpl = (...a) => fetch(...a), now = () => new Date() }) {
  async function request(method, bucket, key, { body, headers = {} } = {}) {
    const path = `/${bucket}/${encodeKey(key)}`;
    const amzDate = now().toISOString().replace(/[:-]|\.\d{3}/g, "");
    const day = amzDate.slice(0, 8);
    const payload = body ? Buffer.from(body) : Buffer.alloc(0);
    const payloadHash = sha256(payload);
    const canonical = [
      method, path, "",
      `host:${HOST}`, `x-amz-content-sha256:${payloadHash}`, `x-amz-date:${amzDate}`, "",
      "host;x-amz-content-sha256;x-amz-date", payloadHash,
    ].join("\n");
    const scope = `${day}/${REGION}/s3/aws4_request`;
    const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
    const kSigning = hmac(hmac(hmac(hmac("AWS4" + secretAccessKey, day), REGION), "s3"), "aws4_request");
    const signature = crypto.createHmac("sha256", kSigning).update(toSign).digest("hex");
    return fetchImpl(`https://${HOST}${path}`, {
      method,
      headers: {
        ...headers,
        "x-amz-date": amzDate,
        "x-amz-content-sha256": payloadHash,
        authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=${signature}`,
      },
      body: body ? payload : undefined,
    });
  }

  const fail = async (r, what) => { throw new Error(`Object Storage ${what}: ${r.status} ${(await r.text()).slice(0, 200)}`); };

  return {
    async get(bucket, key) {
      const r = await request("GET", bucket, key);
      if (r.status === 404) return null;
      if (!r.ok) await fail(r, `GET ${key}`);
      return Buffer.from(await r.arrayBuffer());
    },
    async put(bucket, key, body, contentType, cacheControl) {
      const headers = { "content-type": contentType };
      if (cacheControl) headers["cache-control"] = cacheControl;
      const r = await request("PUT", bucket, key, { body, headers });
      if (!r.ok) await fail(r, `PUT ${key}`);
    },
    async del(bucket, key) {
      const r = await request("DELETE", bucket, key);
      if (!r.ok && r.status !== 404) await fail(r, `DELETE ${key}`);
    },
  };
}

module.exports = { createS3 };
