// Serves the board from the private repo. A device that entered the password once stays trusted:
// the password is kept on the device, so a new token.enc is unlocked again without asking.
const API = "https://api.github.com/repos/BotAndis/tib-board-daten/contents/";
const BASE = new URL("./", self.location).pathname;
const TOKEN_KEY = BASE + "__token", PW_KEY = BASE + "__pw";
const TYPES = {
  html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8", json: "application/json; charset=utf-8", md: "text/markdown; charset=utf-8",
  txt: "text/plain; charset=utf-8", csv: "text/csv; charset=utf-8", svg: "image/svg+xml", png: "image/png",
  jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif",
  ico: "image/x-icon", pdf: "application/pdf", glb: "model/gltf-binary", gltf: "model/gltf+json",
  mp4: "video/mp4", webm: "video/webm", woff2: "font/woff2", woff: "font/woff", dxf: "application/dxf",
};

const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function decryptToken(pw) {
  const enc = await (await fetch(BASE + "token.enc", { cache: "no-store" })).json();
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "PBKDF2", salt: b64(enc.salt), iterations: enc.iter, hash: "SHA-256" },
    base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(enc.iv) }, key, b64(enc.data)));
}

const auth = () => caches.open("tib-auth");
const read = async k => { const r = await (await auth()).match(k); return r ? r.text() : null; };
let token, unlocking;
// Fresh token from token.enc with the stored password; a wrong (changed) password forgets the device.
function unlock() {
  return unlocking ||= (async () => {
    const pw = await read(PW_KEY);
    if (!pw) return null;
    try {
      const t = await decryptToken(pw);
      await (await auth()).put(TOKEN_KEY, new Response(t));
      return t;
    } catch (e) {
      if (e.name === "OperationError") await (await auth()).delete(PW_KEY);
      return null;
    }
  })().finally(() => { unlocking = null; });
}
async function getToken() {
  if (token === undefined) token = await read(TOKEN_KEY);
  if (!token) token = await unlock();
  return token;
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("message", e => { if (e.data === "token") token = undefined; });

async function fromRepo(path, cache, key, retry = true) {
  const t = await getToken();
  if (!t) return null;
  const cached = await cache.match(key);
  const headers = { Authorization: "Bearer " + t, Accept: "application/vnd.github.raw" };
  if (cached?.headers.get("x-etag")) headers["If-None-Match"] = cached.headers.get("x-etag");
  const r = await fetch(API + path + "?ref=main", { headers, cache: "no-store" });
  if (r.status === 304 && cached) return cached;
  if (r.status === 401) {
    token = null;
    await (await auth()).delete(TOKEN_KEY);
    return retry ? fromRepo(path, cache, key, false) : null;
  }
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
    // Always asks GitHub first (unchanged files cost only a 304), the cached copy is the offline fallback.
    try { return (await fromRepo(path, cache, key)) || fetch(e.request); }
    catch { return (await cache.match(key)) || Response.error(); }
  })());
});
