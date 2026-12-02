import { predict, InputError } from "../engine.mjs";
import { makeCsv } from "../export.mjs";

const publicFiles = new Set(["/", "/index.html", "/static/screen.css", "/static/screen.js"]);
const maxBytes = 64 * 1024;

function json(body, status = 200) {
  return Response.json(body, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

async function readPayload(request) {
  if (!request.body) throw new SyntaxError();
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel();
      throw new RangeError();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function onRequest(context) {
  const { request } = context;
  const path = new URL(request.url).pathname;
  if (request.method === "GET" || request.method === "HEAD") {
    if (publicFiles.has(path)) return context.next();
    if (path === "/healthz") return json({ site: "aquaculture-server-screening", status: "ok", fish: 20, chemicals: 13 });
  }
  if (path !== "/api/predict" && path !== "/api/export") return json({ error: "没有此页面。" }, 404);
  if (request.method !== "POST") return json({ error: "请通过页面提交预测参数。" }, 405);
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return json({ error: "请使用 JSON 提交预测输入。" }, 415);
  }
  if (Number(request.headers.get("content-length")) > maxBytes) return json({ error: "请求超过大小上限。" }, 413);
  let payload;
  try {
    payload = await readPayload(request);
  } catch (error) {
    return error instanceof RangeError
      ? json({ error: "请求超过大小上限。" }, 413)
      : json({ error: "JSON 格式有误。" }, 400);
  }
  try {
    const result = predict(payload);
    if (path === "/api/predict") return json(result);
    return new Response(makeCsv(payload, result), { headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="aquaculture-risk.csv"',
      "cache-control": "no-store", "x-content-type-options": "nosniff"
    } });
  } catch (error) {
    if (error instanceof InputError) return json({ error: error.message }, 400);
    return json({ error: "本次计算未完成，请重新提交。" }, 500);
  }
}
