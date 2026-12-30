import { effects, navigation, state } from "../core/context.js";
import { DATA } from "../core/data.js";
import { $, btn, dialog, esc, icon } from "../core/dom.js";
import { exName, t } from "../core/i18n.js";
import { activeSession, motion, moveVariants } from "../core/session.js";
import { cancelTimer, tickTimers } from "./timers.js";

export function selectFigure() {
  if (document.documentElement.dataset.figure===state.figure) return;
  document.documentElement.dataset.figure=state.figure;
}

export function refreshFigure() {
  selectFigure();
  motion?.dispose();
  for (const b of document.querySelectorAll('[data-action="figure"]'))
    b.setAttribute("aria-pressed",b.dataset.value===state.figure);
  for (const wrap of document.querySelectorAll(".stageWrap")) {
    wrap.dataset.figure=state.figure;
    if (wrap.dataset.view!=="video") mountLocalMode(wrap);
  }
}
window.addEventListener("pageshow",e=>{
  if (e.persisted) mountStages(dialog.open ? dialog : $("main"));
});
export function mountStages(root) {
  const wrap = $(".stageWrap",root);
  if (wrap && (!dialog.open || root===dialog)) mountMotion(wrap);
}

export function mountMotion(wrap,play=false) {
  const {code,mode,view} = wrap.dataset;
  if (view!=="motion") return;
  const available = motion?.has(code,mode);
  const fallback = () => {
    const src = motion?.poster(code,mode);
    const image = src ? `<img class="motionPoster" src="${esc(src)}" alt="${esc(exName(code))}">` : "";
    $(".stage",wrap).innerHTML = image + (available
      ? btn(esc(t("Play motion")),"playMotion","","posterPlay")
      : `<small class="posterCaption">${esc(t("Base pose · follow the variation cues"))}</small>`);
    for (const tool of wrap.querySelectorAll('[data-action="pause"],[data-action="speed"]')) tool.hidden = true;
  };
  if (!available || !play && matchMedia("(prefers-reduced-motion: reduce)").matches) return fallback();
  if (!dialog.open || wrap.closest("dialog")) motion.mount(wrap,fallback,play);
}
const stageIcons = {
  pause:'<svg class="stageIcon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h4v14H6zM14 5h4v14h-4z" fill="currentColor" stroke="none"/></svg>',
  replay:'<svg class="stageIcon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5"/></svg>'
};
export function pauseEmbeds(root) {
  const frames = root ? root.querySelectorAll("iframe") : document.querySelectorAll(".stage iframe");
  frames.forEach(f => {
    try { f.contentWindow?.postMessage('{"event":"command","func":"pauseVideo","args":""}',"https://www.youtube-nocookie.com"); } catch {}
  });
}

export function clearVideo(root) {
  motion?.release(root);
  pauseEmbeds(root);
}
window.__goodstretchPauseMedia = () => {
  effects.pauseAuto?.();
  motion?.suspend(true);
  pauseEmbeds();
};
function stageBarHtml(id,variant,view,allowAuto) {
  const v = videoSpec(id,variant);
  const seg = (k,lbl) => btn(esc(lbl),"stageView",k,"segBtn",`aria-pressed="${view===k}"`);
  const auto = allowAuto ? btn(icon("Play")+esc(t("Auto")),"startAuto","","autoStart") : "";
  const tabs = v || allowAuto ? `<div class="stageModes" role="group" aria-label="${esc(t("Display mode"))}">${seg("motion",t("Motion"))}${v ? seg("video",t("Video")) : ""}</div>` : "";
  const varBtn = id === "E11" ? btn("⇄ "+esc(variant === "heel-tap" ? t("W2 Heel-Tap") : t("W3 Full Reach")),"variant","","auxBtn",`aria-label="${esc(t("Switch exercise variation"))}"`) : "";
  const tools = view === "motion"
    ? `<div class="stageAux">${btn(stageIcons.pause,"pause","","auxBtn",`data-paused="false" aria-pressed="false" aria-label="${esc(t("Pause animation"))}"`)}${btn('<span class="speedVal">1×</span>',"speed","","auxBtn speedBtn",`data-speed="1" aria-pressed="false" aria-label="${esc(t("Toggle speed"))}"`)}</div>`
    : `<div class="stageAux">${btn(stageIcons.replay,"replay","","auxBtn",`aria-label="${esc(t("Replay clip"))}"`)}<a class="auxLink" href="https://www.youtube.com/watch?v=${v.id}&amp;t=${v.start || 0}s" target="_blank" rel="noopener" title="${esc(v.title || "")}">${esc(v.channel || "YouTube")} ↗</a></div>`;
  const overlay = tabs || tools ? `<div class="stageOverlay">${tabs}${tools}</div>` : "";
  return `<div class="stageBar">${overlay}${auto}</div>` + varBtn;
}

function mirrorMedia(id,variant,view,side) {
  if (!side || view==="video") return false;
  const working = motion?.workingSide?.(id,variant);
  return !!working && side!==working[0].toUpperCase();
}

export function stage(id,variant,view,side,hold="",allowAuto=false) {
  variant ??= motion?.defaultVariant(id) ?? (id==="E11" ? "full-reach" : "preview");
  const mirror = mirrorMedia(id,variant,"motion",side);
  return `<div class="stageWrap${mirror ? " mirrored" : ""}" data-figure="${state.figure}" data-hold="${Number(hold)||0}" data-code="${id}" data-mode="${variant}" data-view="motion" data-side="${side || ""}" data-label="${esc(exName(id))}">
    <div class="stage" data-code="${id}" data-mode="${variant}"></div>
    <div class="stageControls"${allowAuto ? " data-auto" : ""}>${view==="auto" ? "" : stageBarHtml(id,variant,"motion",allowAuto)}</div>
  </div>`;
}

export function videoSpec(id,variant) {
  const ex = DATA.exercises[id];
  return variant === "heel-tap" && ex.videoHeelTap || ex.video;
}

export function externalVideo(v) {
  const credit = v.channel ? `${esc(v.channel)} · ` : "";
  return `<a href="https://www.youtube.com/watch?v=${v.id}&amp;t=${v.start || 0}s" target="_blank" rel="noopener">${credit}${esc(t("Open YouTube ›"))}</a>`;
}

function refreshControls(wrap) {
  const controls = $(".stageControls",wrap);
  const {code,mode,view} = wrap.dataset;
  controls.innerHTML = stageBarHtml(code,mode,view,controls.hasAttribute("data-auto"));
}

function mountVideo(wrap) {
  clearVideo(wrap);
  const {code,mode} = wrap.dataset;
  const v = videoSpec(code,mode);
  if (!v) return mountLocalMode(wrap);
  const box = $(".stage",wrap);
  box.classList.add("videoActive");
  wrap.dataset.view = "video";
  refreshControls(wrap);
  if (location.protocol === "file:" || navigator.onLine === false) {
    box.innerHTML = `<div class="stageFallback"><p>${esc(location.protocol === "file:" ? t("Inline video requires HTTPS") : t("Offline — video unavailable"))}</p><div class="row" style="justify-content:center">${externalVideo(v)}${btn(esc(t("Use Motion")),"stageView","motion","chip")}</div></div>`;
    return;
  }
  const url = `https://www.youtube-nocookie.com/embed/${v.id}?start=${v.start || 0}&end=${v.end}&autoplay=1&playsinline=1&rel=0&enablejsapi=1&origin=${encodeURIComponent(location.origin)}`;
  box.innerHTML = `<iframe title="${esc(v.title)}" src="${esc(url)}" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; fullscreen" allowfullscreen></iframe>`;
}

export function mountLocalMode(wrap,play=false) {
  const {code,mode} = wrap.dataset;
  clearVideo(wrap);
  const box = $(".stage",wrap);
  box.classList.remove("videoActive");
  box.innerHTML = "";
  wrap.dataset.view = "motion";
  wrap.classList.toggle("mirrored",mirrorMedia(code,mode,"motion",wrap.dataset.side));
  if (!wrap.closest(".autoView")) refreshControls(wrap);
  mountMotion(wrap,play);
}
export const stageActions = {
  playMotion(_,b) { mountLocalMode(b.closest(".stageWrap"),true); },
  pause(_,b) { motion?.toggle(b.closest(".stageWrap"),"pause"); },
  speed(_,b) { motion?.toggle(b.closest(".stageWrap"),"speed"); },
  stageView(view,b) {
    const wrap = b.closest(".stageWrap");
    if (!wrap) return;
    if (wrap.dataset.view === view) return;
    if (view === "video") mountVideo(wrap);
    else mountLocalMode(wrap);
  },
  variant(_,b) {
    const wrap = b.closest(".stageWrap");
    if (!wrap) return;
    const next = wrap.dataset.mode === "heel-tap" ? "full-reach" : "heel-tap";
    const inDialog = !!wrap.closest("dialog");
    if (!inDialog && navigation.page === "Today") {
      const s = activeSession();
      if (!s.safety && !s.completedDay && s.move?.id === "E11") {
        moveVariants[s.key] = next;
        cancelTimer("timer");
        tickTimers();
      }
    }
    wrap.dataset.mode = next;
    const box = $(".stage",wrap);
    if (box) box.dataset.mode = next;
    if (wrap.dataset.view === "video") { mountVideo(wrap); return; }
    mountLocalMode(wrap);
  },
  replay(_,b) {
    const wrap = b.closest(".stageWrap");
    if (wrap) mountVideo(wrap);
  }
};
