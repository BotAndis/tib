// Serves the board from the private repo once the password page has stored the read token.
const API = "https://api.github.com/repos/BotAndis/tib-board-daten/contents/";
const BASE = new URL("./", self.location).pathname;
const TOKEN_KEY = BASE + "__token";
const TYPES = {
  html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8", json: "application/json; charset=utf-8", md: "text/markdown; charset=utf-8",
  txt: "text/plain; charset=utf-8", csv: "text/csv; charset=utf-8", svg: "image/svg+xml", png: "image/png",
  jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif",
  ico: "image/x-icon", pdf: "application/pdf", glb: "model/gltf-binary", gltf: "model/gltf+json",
  mp4: "video/mp4", webm: "video/webm", woff2: "font/woff2", woff: "font/woff", dxf: "application/dxf",
};

let token;
const getToken = async () => {
  if (token === undefined) {
    const r = await (await caches.open("tib-auth")).match(TOKEN_KEY);
    token = r ? await r.text() : null;
  }
  return token;
};
const dropToken = async () => { token = null; await (await caches.open("tib-auth")).delete(TOKEN_KEY); };

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("message", e => { if (e.data === "token") token = undefined; });

async function fromRepo(path, cache, key) {
  const t = await getToken();
  const cached = await cache.match(key);
  const headers = { Authorization: "Bearer " + t, Accept: "application/vnd.github.raw" };
  if (cached?.headers.get("x-etag")) headers["If-None-Match"] = cached.headers.get("x-etag");
  const r = await fetch(API + path + "?ref=main", { headers, cache: "no-store" });
  if (r.status === 304 && cached) return cached;
  if (r.status === 401) { await dropToken(); return null; }
  if (!r.ok) return cached || new Response("", { status: r.status });
  const ext = path.split(".").pop().toLowerCase();
  const h = new Headers({ "Content-Type": TYPES[ext] || "application/octet-stream" });
  if (r.headers.get("ETag")) h.set("x-etag", r.headers.get("ETag"));
  const res = new Response(await r.blob(), { status: 200, headers: h });
  await cache.put(key, res.clone());
  return res;
}

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || !url.pathname.startsWith(BASE)) return;
  let path = url.pathname.slice(BASE.length);
  if (path === "sw.js" || path === "token.enc") return;
  if (path === "" || path.endsWith("/")) path += "index.html";
  e.respondWith((async () => {
    if (!(await getToken())) return fetch(e.request);
    const cache = await caches.open("tib-data");
    const key = BASE + path;
    // Pages and data always ask GitHub first; images and files show the cached copy and refresh behind it.
    if (/\.(html|json|md|txt|js|css)$/i.test(path)) {
      try { return (await fromRepo(path, cache, key)) || fetch(e.request); }
      catch { return (await cache.match(key)) || Response.error(); }
    }
    const cached = await cache.match(key);
    const fresh = fromRepo(path, cache, key).catch(() => cached);
    if (cached) { e.waitUntil(fresh); return cached; }
    return (await fresh) || fetch(e.request);
  })());
});
