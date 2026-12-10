// Serves site/ locally the way Cloudflare's static assets do: /pricing answers from pricing.html, and every response
// carries the headers in site/_headers (so the Content-Security-Policy is tested too). Paths the Worker answers in
// production (/download/*, /donate, /v1/*) are not served here.
// Usage: node scripts/serve-site.mjs [port]   (default 8787)
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../site/", import.meta.url));
const port = Number(process.argv[2] || process.env.PORT || 8787);
const types = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".txt": "text/plain; charset=utf-8", ".xml": "application/xml",
};

// The "/*" block of _headers.
const headers = {};
for (const line of (await readFile(join(root, "_headers"), "utf8")).split("\n")) {
  const m = line.match(/^\s+([\w-]+):\s*(.+)$/);
  if (m) headers[m[1]] = m[2];
}
headers["Cache-Control"] = "no-store";

async function file(path) {
  try { return (await stat(path)).isFile() ? path : null; } catch { return null; }
}

createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const rel = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
  const base = join(root, rel);
  const hit = (await file(base)) || (await file(base + ".html")) || (await file(join(base, "index.html")));
  if (!hit || !hit.startsWith(root) || rel.includes("_headers")) {
    res.writeHead(404, { ...headers, "Content-Type": "text/plain; charset=utf-8" });
    res.end(`Not served locally: ${url.pathname} (in production the Worker answers it)\n`);
    return;
  }
  res.writeHead(200, { ...headers, "Content-Type": types[extname(hit)] || "application/octet-stream" });
  res.end(await readFile(hit));
}).listen(port, () => console.log(`Sunshine site on http://localhost:${port}`));
