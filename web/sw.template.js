const CACHE_NAME = {{CACHE_NAME}};
const SHELL_HASH = {{SHELL_HASH}};
const SHELL_CACHE = CACHE_NAME + "-" + SHELL_HASH;
const ART_ASSETS = {{ART_ASSETS}};
const LOCALE_ASSETS = {{LOCALE_ASSETS}};
const MOTION_ASSETS = {{MOTION_ASSETS}};
const MOTION_CACHE = {{MOTION_CACHE}};
const ASSETS = [
  "motion/player.js", "motion/manifest.json", "motion/LICENSES.txt",
  "./",
  "./index.html",
  "./manifest.json",
  "./icons/icon-192.png",
  "./icons/logo.svg",
  "./icons/icon-512.png"
];

function cacheable(response) {
  return response.status === 200 && response.type === "basic" && !response.redirected;
}
async function sliceRange(response, header) {
  const buf = await response.arrayBuffer();
  const size = buf.byteLength;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) {
    return new Response(null, {status: 416, headers: {"Content-Range": "bytes */" + size}});
  }
  let start, end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!suffix) return new Response(null, {status: 416, headers: {"Content-Range": "bytes */" + size}});
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || start > end) {
    return new Response(null, {status: 416, headers: {"Content-Range": "bytes */" + size}});
  }
  const chunk = buf.slice(start, end + 1);
  return new Response(chunk, {
    status: 206,
    statusText: "Partial Content",
    headers: {
      "Content-Type": response.headers.get("Content-Type") || "application/octet-stream",
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Accept-Ranges": "bytes",
      "Content-Length": String(chunk.byteLength)
    }
  });
}
async function cacheAsset(cache, request) {
  const response = await fetch(request);
  if (!cacheable(response)) throw Error("Invalid asset response");
  await cache.put(request,response);
}
async function installShell(cache, requests) {
  await Promise.all(requests.map(request => cacheAsset(cache, request)));
}
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(async (cache) => {
      const requests = [...ASSETS, ...LOCALE_ASSETS].map(url => new Request(url, {cache:"reload"}));
      await installShell(cache, requests);
      // First install uses the default figure. The client selects subsequent Form sets.
      const motion = await caches.open(MOTION_CACHE);
      await installShell(motion, MOTION_ASSETS.filter(url => url.endsWith("-form.webp") && !url.startsWith("motion/female/"))
        .map(url => new Request(url, {cache:"reload"})));
      await Promise.allSettled(ART_ASSETS.map(url => cacheAsset(cache,url)));
    }).then(() => self.skipWaiting())
  );
});

let changingFigure = Promise.resolve();
self.addEventListener("message", event => {
  const figure=event.data?.figure;
  if (!["male","female"].includes(figure)) return;
  changingFigure=changingFigure.catch(()=>{}).then(async ()=>{
    const motion=await caches.open(MOTION_CACHE);
    const shell=await caches.open(SHELL_CACHE);
    const female=figure==="female";
    const forms=MOTION_ASSETS.filter(path=>path.endsWith("-form.webp"));
    const selected=path=>path.startsWith("motion/female/")===female;
    const all=[...forms,...ART_ASSETS];
    const wanted=all.filter(selected);
    const stale=all.filter(path=>!selected(path));
    // Fetch and cache every replacement asset first; delete previous figure's Form cache only if all succeed.
    const results=await Promise.allSettled(wanted.map(async path=>{
      const cache=path.startsWith("art/") ? shell : motion;
      if (!await cache.match(path)) await cacheAsset(cache,path);
    }));
    if (results.every(r=>r.status==="fulfilled")) {
      await Promise.allSettled(stale.map(path=>{
        const cache=path.startsWith("art/") ? shell : motion;
        return cache.delete(path);
      }));
    }
  });
  event.waitUntil(changingFigure);
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => (k.startsWith("goodstretch-v") || k.startsWith("goodstretch-motion-v")) && k !== SHELL_CACHE && k !== MOTION_CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  // Leave external requests to the browser
  if (event.request.method !== "GET" || url.origin !== self.location.origin || url.search) return;
  if (!url.href.startsWith(self.registration.scope)) return;
  const path = url.href.slice(self.registration.scope.length);
  if (MOTION_ASSETS.includes(path)) {
    const range = event.request.headers.get("range");
    event.respondWith((async () => {
      const cache = await caches.open(MOTION_CACHE);
      const hit = await cache.match(url.href);
      if (hit) return range ? sliceRange(hit, range) : hit;
      const response = await fetch(url.href);
      if (cacheable(response)) {
        try { await cache.put(url.href, response.clone()); } catch { /* Storage full. */ }
        return range ? sliceRange(response, range) : response;
      }
      return response;
    })());
    return;
  }
  if (![...ASSETS, ...LOCALE_ASSETS, ...ART_ASSETS].some(asset => new URL(asset, self.registration.scope).href === url.href)) {
    event.respondWith(new Response(null, {status:404}));
    return;
  }
  event.respondWith(
    caches.open(SHELL_CACHE).then(async cache => {
      const hit = await cache.match(event.request);
      if (hit) return hit;
      const response = await fetch(event.request);
      if (cacheable(response)) {
        try { await cache.put(event.request, response.clone()); } catch { /* Storage full. */ }
      }
      return response;
    })
  );
});
