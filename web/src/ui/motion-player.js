// Classic script. The builder also writes a local manifest for file: origins
// where browsers prohibit a JSON fetch. No prescriptions enter the page.
(() => {
  const local = /*FILE_MANIFEST*/{};
  const file = location.protocol === "file:";
  const inventory = file ? Promise.resolve(local) :
    fetch("motion/manifest.json").then(r => r.ok ? r.json() : null).catch(() => null);
  const cache = new Map();
  const sessions = new WeakMap();
  let active, nativeSuspended = false, docHidden = document.hidden;
  const settings = wrap => {
    const owner = wrap.closest("dialog") ? wrap : document;
    if (!sessions.has(owner)) sessions.set(owner,{paused:false, speed:1});
    return sessions.get(owner);
  };
  function evict(path) {
    if (cache.has(path)) URL.revokeObjectURL(cache.get(path));
    cache.delete(path);
  }
  function release(wrap,fade=false) {
    if (!active || (wrap && !wrap.contains(active.wrap))) return;
    const {video,layer,abort,frame,raf,options,key} = active;
    options.continueAt = !fade && video.readyState>=2 ? {key,time:video.currentTime,variant:active.variant,extended:active.extended} : null;
    active = null;
    abort.abort();
    if (frame!==undefined) video.cancelVideoFrameCallback?.(frame);
    cancelAnimationFrame(raf);
    video.onerror = null;
    video.pause();
    if (fade) {
      // Freeze the actual displayed frame while releasing its decoder immediately.
      const still = document.createElement("canvas");
      still.style.transform = getComputedStyle(video).transform;
      still.width = 1260;
      still.height = 720;
      if (video.readyState >= 2) still.getContext("2d").drawImage(video,0,0);
      else still.style.background = 'center/contain no-repeat url("' + video.poster + '")';
      video.replaceWith(still);
      layer.classList.add("fading");
      setTimeout(() => layer.remove(),150);
    } else layer.remove();
    video.removeAttribute("src");
    video.load();
  }
  function dispose() {
    release();
    for (const key of cache.keys()) evict(key);
  }
  function refresh() {
    if (!active) return;
    const state = active;
    const {wrap,video,options} = state;
    const pause = wrap.querySelector('[data-action="pause"]');
    const speed = wrap.querySelector('[data-action="speed"]');
    if (!pause || !speed) return;
    pause.dataset.paused = options.paused;
    pause.setAttribute("aria-pressed",options.paused);
    const pauseLabel = options.paused ? "Resume animation" : "Pause animation";
    pause.setAttribute("aria-label",window.__goodstretchT?.(pauseLabel) || pauseLabel);
    pause.querySelector("path").setAttribute("d",options.paused ? "M7 5v14l12-7z" : "M6 5h4v14H6zM14 5h4v14h-4z");
    speed.dataset.speed = options.speed;
    speed.setAttribute("aria-pressed",options.speed !== 1);
    speed.querySelector("span").textContent = options.speed+"×";
    video.defaultPlaybackRate = video.playbackRate = options.speed;
    if (options.paused || nativeSuspended || docHidden) video.pause();
    else if (video.hasAttribute("src") && video.paused) video.play().catch(e => {
      if (active !== state || e.name === "AbortError") return;
      if (e.name === "NotAllowedError") { options.paused=true; refresh(); }
      else state.fail();
    });
  }
  function hud(state,clip) {
    const {layer,video} = state;
    const label = layer.querySelector("b"), bar = layer.querySelector("i");
    // A longer knee-supported hold must never substitute for an ankle lever.
    const kneeExtra = state.key==="S03" && state.variant==="phase1-knee-20" &&
      [25,30].includes(+state.wrap.dataset.hold) ? +state.wrap.dataset.hold-20 : 0;
    const extra = clip.compatibleVariants?.includes(state.variant) ? clip.extendHoldSeconds : kneeExtra;
    const end = extra && clip.phases.find(p=>p[2]==="breathe")[1];
    let previous = 0;
    function draw(t) {
      if (extra) {
        if (video.seeking) return;
        // A delayed callback can land well inside release. Keep the HUD on
        // Breathe until the first frame of the extra full cycles is presented.
        const wrapped = t < previous && t < clip.phases[0][1];
        if (!state.extended && previous < end && (t >= end || wrapped && previous >= end-extra)) {
          state.extended = true;
          previous = video.currentTime = end-extra;
          return;
        }
        if (wrapped) state.extended = false;
        previous = t;
      }
      const phase = clip.phases.find(([a,b])=>a<=t && t<b) || clip.phases.at(-1);
      const rawLabel = clip.labels[phase[2]];
      label.textContent = window.__goodstretchHud?.(rawLabel) || rawLabel;
      bar.style.transform = "scaleX("+Math.min(1,(t+(state.extended ? extra : 0))/(clip.duration+extra))+")";
      layer.dataset.time = t;
    }
    function frame(_,metadata) {
      if (state !== active) return;
      draw(metadata?.mediaTime ?? video.currentTime);
      if (video.requestVideoFrameCallback) state.frame = video.requestVideoFrameCallback(frame);
      else state.raf = requestAnimationFrame(frame);
    }
    frame();
  }
  function entry(map,key) {
    const clip=map?.[key];
    return document.documentElement?.dataset?.figure==="female" ? clip?.figures?.female : clip;
  }
  function id(code,variant) {
    const key = code==="E11" ? code+"-"+(variant ?? "full-reach") : code;
    const clip = entry(local,key);
    return clip && (variant == null || variant===clip.variant || clip.compatibleVariants?.includes(variant)) ? key : null;
  }
  function formEntry(code,variant) {
    const matched = id(code,variant);
    if (matched) return entry(local,matched);
    if (document.documentElement?.dataset?.figure!=="female") return null;
    return entry(local,code==="E11" ? code+"-"+(variant ?? "full-reach") : code);
  }
  async function mount(wrap, fallback, fade=false) {
    release();
    const key = id(wrap.dataset.code,wrap.dataset.mode);
    const spec = entry(local,key);
    if (!spec || wrap.dataset.view !== "motion") return;
    const layer = document.createElement("div");
    layer.className = "motionLayer"+(fade ? " fading" : "");
    layer.innerHTML = '<video playsinline muted loop preload="auto"></video><b></b><span><i></i></span>';
    const video = layer.querySelector("video");
    video.muted = true;
    video.poster = spec.poster;
    video.setAttribute("aria-label",wrap.dataset.label);
    const abort = new AbortController();
    const state = active = {key,variant:wrap.dataset.mode,wrap,video,layer,abort,options:settings(wrap),fail};
    const valid = () => active === state && wrap.isConnected;
    function fail() {
      if (!valid()) return;
      evict(spec.src);
      release();
      fallback();
    }
    video.onerror = fail;
    wrap.querySelector(".stage").append(layer);
    if (fade) { void layer.offsetWidth; layer.classList.remove("fading"); }
    hud(state,spec);
    refresh();
    try {
      const clip = entry(await inventory,key);
      if (!valid()) return;
      if (JSON.stringify(clip) !== JSON.stringify(spec)) return fail();
      let url = clip.src;
      if (!file) {
        url = cache.get(clip.src);
        if (!url) {
          const response = await fetch(clip.src,{signal:abort.signal});
          if (!response.ok) return fail();
          const blob = await response.blob();
          if (!valid()) return;
          if (cache.size>=3) evict(cache.keys().next().value);
          url = URL.createObjectURL(blob);
        }
        cache.delete(clip.src);
        cache.set(clip.src,url);
      }
      const previous = state.options.continueAt;
      if (previous?.key===key && previous.variant===state.variant && previous.time>0) {
        video.addEventListener("loadedmetadata",()=>{
          if (valid()) {state.extended=previous.extended;video.currentTime=previous.time;}
        },{once:true,signal:abort.signal});
      }
      video.src = url;
      refresh();
    } catch { fail(); }
  }
  function toggle(wrap,kind) {
    if (active?.wrap !== wrap) return false;
    const options = active.options;
    if (kind==="pause") options.paused = !options.paused;
    else options.speed = options.speed===1 ? .65 : 1;
    refresh();
    return true;
  }
  function suspend(value) {
    nativeSuspended = value;
    refresh();
  }
  document.addEventListener("visibilitychange",()=>{ docHidden = document.hidden; refresh(); });
  addEventListener("pagehide",dispose);
  window.__goodstretchResumeMedia = () => suspend(false);
  window.StretchMotion = {mount,release,dispose,toggle,suspend,
    workingSide:(code,variant,form)=>(form ? formEntry(code,variant) : entry(local,id(code,variant)))?.[form ? "formStillWorkingSide" : "workingSide"],
    formStill:(code,variant)=>formEntry(code,variant)?.formStill,
    defaultVariant:code=>local[code==="E11" ? "E11-full-reach" : code]?.variant,
    has:(code,variant)=>id(code,variant)!==null};
})();
