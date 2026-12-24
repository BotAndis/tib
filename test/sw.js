// Serves the board from the private repo, always one commit of it as a whole. A device that entered the password
// once stays trusted: the password is kept on the device, so a new token.enc is unlocked again without asking.
const REPO = "https://api.github.com/repos/BotAndis/tib-board-daten/";
const BASE = new URL("./", self.location).pathname;
// The test address (test/) takes the page itself from this branch. Everything else, and every write, is main.
const PAGE = BASE.endsWith("/test/") ? "feat/an-session-senden" : "main";
const HOME = BASE.replace(/test\/$/, "");  // password and token are the same at both addresses
const TOKEN_KEY = HOME + "__token", PW_KEY = HOME + "__pw";
const START = ["index.html", "board.json", "changelog.json"];  // what a new commit needs before the page moves to it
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
  const enc = await (await fetch(HOME + "token.enc", { cache: "no-store" })).json();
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

/* ---------- GitHub: an answer, or an error whose message is the reason the page shows ---------- */
const clock = ms => new Date(ms).toLocaleTimeString("de", { hour: "2-digit", minute: "2-digit" });
let until = 0;  // the end of GitHub's limit
async function api(path, headers = {}, ms = 120000, retry = true) {
  if (Date.now() < until) throw new Error(`GitHub-Limit bis ${clock(until)}`);
  const t = await getToken();
  if (!t) throw new Error("Anmeldung");
  let r;
  try { r = await fetch(REPO + path, { cache: "no-store", signal: AbortSignal.timeout(ms), headers: { Authorization: "Bearer " + t, ...headers } }); }
  catch (e) { throw new Error(e.name === "TimeoutError" ? "keine Antwort" : "kein Netz"); }
  if (r.status === 401) {
    token = null;
    await (await auth()).delete(TOKEN_KEY);
    if (retry) return api(path, headers, ms, false);
    throw new Error("Anmeldung");
  }
  const wait = r.headers.get("retry-after");
  if (r.status === 429 || (r.status === 403 && (wait || r.headers.get("x-ratelimit-remaining") === "0"))) {
    until = wait ? Date.now() + wait * 1000 : Math.max(r.headers.get("x-ratelimit-reset") * 1000, Date.now() + 60000);
    throw new Error(`GitHub-Limit bis ${clock(until)}`);
  }
  if (!r.ok && r.status !== 304) throw new Error("GitHub " + r.status);
  return r;
}

/* ---------- the stand: one commit, its files by path, kept together with the files it has served ---------- */
const store = () => caches.open("tib-stand " + BASE);
const kept = async name => (await (await store()).match(BASE + name))?.json();
const keep = async (name, data) => (await store()).put(BASE + name, Response.json(data)).catch(() => {});
let stand, checked, reason;  // reason: undefined = not asked yet, null = up to date
const current = async () => stand ??= await kept("__files");

// A file the earlier version of this worker has kept: its content decides, so a device does not load everything again.
async function earlier(path, sha) {
  const r = await caches.match(HOME + path, { cacheName: "tib-data" });
  if (!r) return;
  if (PAGE === "main") (await caches.open("tib-data")).delete(HOME + path);
  const data = await r.arrayBuffer();
  const hash = await crypto.subtle.digest("SHA-1", await new Blob([`blob ${data.byteLength}\0`, data]).arrayBuffer());
  if (new Uint8Array(hash).reduce((s, b) => s + b.toString(16).padStart(2, "0"), "") === sha) return data;
}

async function file(path, files) {
  const ext = path.split(".").pop().toLowerCase(), key = `${BASE}__blob/${files[path]}.${ext}`, c = await store();
  const hit = await c.match(key);
  if (hit) return hit;
  const data = await earlier(path, files[path])
    ?? await (await api("git/blobs/" + files[path], { Accept: "application/vnd.github.raw" })).blob().catch(() => { throw new Error("kein Netz"); });
  const res = new Response(data, { headers: { "Content-Type": TYPES[ext] || "application/octet-stream" } });
  await c.put(key, res.clone()).catch(() => {});  // storage full: served all the same
  return res;
}

async function look(page) {
  const old = await current();
  const r = await api("commits/main", { Accept: "application/vnd.github.sha", ...(old && { "If-None-Match": old.etag }) }, 6000);
  let next = old;
  if (r.status !== 304) {
    const commit = (await r.text()).trim();
    const [c, t] = await Promise.all(["git/commits/" + commit, `git/trees/${commit}?recursive=1`].map(async p => (await api(p)).json()));
    // shortcut: GitHub cuts this list at 100,000 files or 7 MB; the repo has 7,000 files and 1 MB
    next = { commit, etag: r.headers.get("ETag"), time: c.committer.date, files: Object.fromEntries(t.tree.filter(f => f.type === "blob").map(f => [f.path, f.sha])) };
  }
  if (PAGE !== "main" && (page || next !== old)) {
    const { sha } = await (await api("contents/index.html?ref=" + PAGE)).json();
    if (next.files["index.html"] !== sha) next = { ...next, files: { ...next.files, "index.html": sha } };
  }
  if (next === old) return;
  await Promise.all(START.filter(p => next.files[p]).map(p => file(p, next.files)));
  await keep("__files", next);
  stand = next;
  const used = new Set(Object.values(next.files)), c = await store();
  for (const k of await c.keys()) { const sha = /__blob\/(\w+)/.exec(k.url)?.[1]; if (sha && !used.has(sha)) c.delete(k); }
}
// shortcut: one stand for all tabs, so a tab that is still loading while another one finds a new commit can get files of both
let looking = Promise.resolve();
const check = page => looking = looking.then(async () => {
  try { await look(page); reason = null; await keep("__checked", checked = Date.now()); }
  catch (e) { reason = e.message; checked ??= await kept("__checked"); }
});

/* ---------- not from the repo, kept for work without a network ---------- */
async function library(req) {  // the address names the exact version, so a copy never gets old
  const c = await caches.open("tib-lib"), hit = await c.match(req.url);
  if (hit) return hit;
  const r = await fetch(req);
  if (r.ok) await c.put(req.url, r.clone()).catch(() => {});
  return r;
}
// The last 10 originals up to 60 MB. With a network the file server is always asked (the browser revalidates by ETag), the copy is only for offline.
let keeping = Promise.resolve();
async function original(e) {
  const url = e.request.url, c = await caches.open("tib-originals");
  let r;
  try { r = await fetch(e.request); } catch (err) { const copy = await c.match(url); if (copy) return copy; throw err; }
  const size = +r.headers.get("Content-Length");
  if (r.status === 200 && r.type === "cors" && size > 0 && size <= 60e6) {
    const copy = r.clone();
    e.waitUntil(keeping = keeping.then(async () => {
      const order = await (await c.match("/order"))?.json() ?? [], had = order.find(o => o.url === url);
      // shortcut: the server does not let a page read its ETag, so a changed file of exactly the same size keeps the old offline copy
      if (had?.size === size) copy.body.cancel(); else await c.put(url, copy);
      const next = [...order.filter(o => o !== had), { url, size }];
      while (next.length > 10) await c.delete(next.shift().url);
      await c.put("/order", Response.json(next));
    }).catch(() => {}));
  }
  return r;
}

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  if (url.host === "cdn.jsdelivr.net" && /@\d+\.\d+\.\d+/.test(url.pathname)) return e.respondWith(library(e.request));
  if (url.origin !== location.origin) { if (e.request.mode === "cors" && !REPO.startsWith(url.origin)) e.respondWith(original(e)); return; }
  if (!url.pathname.startsWith(BASE)) return;
  let path = decodeURIComponent(url.pathname.slice(BASE.length));
  if (["sw.js", "token.enc", "icon.png"].includes(path) || path.startsWith("test/")) return;
  if (path === "" || path.endsWith("/")) path += "index.html";
  e.respondWith((async () => {
    if (!(await getToken()) && !(await current())) return fetch(e.request);  // the password page
    if (path === "__stand") {
      if (url.search === "?check" || reason === undefined) await check();
      const s = await current();
      return Response.json({ commit: s?.commit, time: s?.time, checked, reason });
    }
    if (e.request.mode === "navigate" && path === "index.html") {
      await check(true);
      if (reason === "Anmeldung" && !(await read(PW_KEY))) return fetch(e.request);  // the password was changed
    }
    if (!(await current())?.files[path] && !(checked > Date.now() - 3000)) await check();  // a new file can be asked for before the next look
    const files = (await current())?.files;
    if (files && !files[path]) return new Response("", { status: 404 });
    let why = reason;
    try { if (files) return await file(path, files); } catch (err) { why = err.message; }
    return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font:16px system-ui;padding:40px">${why}`, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } });
  })());
});
