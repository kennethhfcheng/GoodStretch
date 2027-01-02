const CACHE_NAME = {{CACHE_NAME}};
const SHELL_HASH = {{SHELL_HASH}};
const SHELL_CACHE = CACHE_NAME + "-" + SHELL_HASH;
const LOCALE_ASSETS = {{LOCALE_ASSETS}};
const AUDIO_ASSETS = {{AUDIO_ASSETS}};
const AUDIO_CACHE = {{AUDIO_CACHE}};
const MOTION_ASSETS = {{MOTION_ASSETS}};
const MOTION_CACHE = {{MOTION_CACHE}};
const DISCOVERY_PATHS = {{DISCOVERY_PATHS}};
const ASSETS = [
  "audio/manifest.json",
  "notices.js", "motion/player.js", "motion/manifest.json", "motion/LICENSES.txt",
  "./",
  "./index.html",
  {{STYLE_URL}},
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
async function installShell(cache, requests, missingOnly = false) {
  const pending = missingOnly
    ? (await Promise.all(requests.map(async r => (await cache.match(r.url)) ? null : r))).filter(Boolean)
    : requests;
  for (let i = 0; i < pending.length; i += 6) {
    await Promise.all(pending.slice(i, i + 6).map(request => cacheAsset(cache, request)));
  }
}
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(async (cache) => {
      const requests = [...ASSETS, ...LOCALE_ASSETS].map(url => new Request(url, {cache:"reload"}));
      await installShell(cache, requests);
      // Cache all small posters once; skip already cached posters on code-only updates.
      const motion = await caches.open(MOTION_CACHE);
      await installShell(motion, MOTION_ASSETS.filter(url => url.endsWith("-poster.webp"))
        .map(url => new Request(url, {cache:"reload"})), true);
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter(k => /^goodstretch-(?:motion-|audio-)?v/.test(k) &&
        ![SHELL_CACHE, MOTION_CACHE, AUDIO_CACHE].includes(k)).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  // Leave external requests to the browser
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  if (!url.href.startsWith(self.registration.scope)) return;
  // Keep query-bearing navigation URLs in the browser, but never cache one
  // shell per query or overwrite the canonical shell with a query response.
  const query = !!url.search && url.href !== new URL({{STYLE_URL}},self.registration.scope).href;
  if (query) {
    url.search = "";
    if (event.request.mode !== "navigate" ||
        !["./","./index.html"].some(path => new URL(path,self.registration.scope).href === url.href)) return;
  }
  const path = url.href.slice(self.registration.scope.length);
  const audio = AUDIO_ASSETS.includes(path);
  if (audio || MOTION_ASSETS.includes(path)) {
    const range = event.request.headers.get("range");
    event.respondWith((async () => {
      const cache = await caches.open(audio ? AUDIO_CACHE : MOTION_CACHE);
      const hit = await cache.match(url.href);
      if (hit && !(audio && event.request.cache === "reload")) return range ? sliceRange(hit, range) : hit;
      let response;
      try {
        response = await fetch(url.href,{cache:"reload"});
      } catch (error) {
        if (hit) return range ? sliceRange(hit, range) : hit;
        throw error;
      }
      if (cacheable(response)) {
        try { await cache.put(url.href, response.clone()); } catch { /* Storage full. */ }
        return range ? sliceRange(response, range) : response;
      }
      return hit ? (range ? sliceRange(hit, range) : hit) : response;
    })());
    return;
  }
  if (DISCOVERY_PATHS.includes(path)) return;
  if (![...ASSETS, ...LOCALE_ASSETS].some(asset => new URL(asset, self.registration.scope).href === url.href)) {
    event.respondWith(new Response(null, {status:404}));
    return;
  }
  const isNav = event.request.mode === "navigate" || path === "" || path === "index.html";
  event.respondWith(
    caches.open(SHELL_CACHE).then(async cache => {
      const hit = query ? await cache.match("./") || await cache.match("./index.html") :
        await cache.match(event.request) || (path === "" ? await cache.match("./") : null);
      const refreshCatalog = path === "audio/manifest.json" && event.request.cache === "reload";
      if (hit && !isNav && !refreshCatalog) return hit;
      try {
        const response = await fetch(event.request);
        if (cacheable(response)) {
          if (!query) try { await cache.put(event.request, response.clone()); } catch { /* Storage full. */ }
          return response;
        }
        return hit || response;
      } catch {
        if (hit) return hit;
        return new Response("Offline", {status: 503});
      }
    })
  );
});
