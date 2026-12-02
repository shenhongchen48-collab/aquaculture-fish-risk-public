import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const official = "https://aquaculture-fish-risk.pages.dev";
const origin = "http://127.0.0.1:8019";
const pages = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/static/screen.js", ["static/screen.js", "text/javascript; charset=utf-8"]],
  ["/static/screen.css", ["static/screen.css", "text/css; charset=utf-8"]],
]);
const endpoints = new Set(["/api/predict", "/api/export"]);
const maxBody = 64 * 1024;

function fail(res, status, error) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({ error }));
}

async function serve(req, res) {
  if (req.headers.host !== new URL(origin).host) return fail(res, 403, "请通过本机预览地址访问。");
  const path = req.url;
  if ((req.method === "GET" || req.method === "HEAD") && pages.has(path)) {
    const [file, type] = pages.get(path);
    let content = await readFile(new URL("./public/" + file, import.meta.url));
    if (file === "index.html") {
      const note = '<p class="hero-description">本机界面预览 · 点击预测或导出后，本次填写的参数将发送到正式网站计算。</p>';
      content = content.toString("utf8").replace("</header>", note + "</header>");
    }
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : content);
    return;
  }
  if (!endpoints.has(path)) return fail(res, 404, "没有此页面。");
  if (req.method !== "POST") return fail(res, 405, "请通过页面提交计算参数。");
  if (req.headers.origin && req.headers.origin !== origin) return fail(res, 403, "只接受本机页面的请求。");
  if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return fail(res, 415, "请使用 JSON 提交参数。");
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBody) {
      req.resume();
      return fail(res, 413, "本次输入超过 64 KiB 上限。");
    }
    chunks.push(chunk);
  }
  const upstream = await fetch(official + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: Buffer.concat(chunks, bytes),
    redirect: "error",
    signal: AbortSignal.timeout(45000),
  });
  const type = upstream.headers.get("content-type") || "";
  const csv = path === "/api/export" && upstream.ok;
  if (!(csv ? type.startsWith("text/csv") : type.startsWith("application/json"))) {
    return fail(res, 502, "正式网站暂时无法返回计算结果。");
  }
  const content = Buffer.from(await upstream.arrayBuffer());
  const headers = { "Content-Type": type, "Cache-Control": "no-store" };
  if (csv) headers["Content-Disposition"] = 'attachment; filename="aquaculture-risk.csv"';
  res.writeHead(upstream.status, headers);
  res.end(content);
}

const server = createServer((req, res) => {
  serve(req, res).catch(() => {
    if (!res.headersSent) fail(res, 502, "页面文件或正式网站暂时无法访问。");
    else res.end();
  });
});
server.on("error", error => {
  console.error(error.code === "EADDRINUSE" ? "8019 端口正在使用，请关闭已有预览后重试。" : error.message);
  process.exitCode = 1;
});
server.listen(8019, "127.0.0.1", () => console.log("本机界面预览：" + origin + "/"));
