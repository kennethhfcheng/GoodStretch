import { navigation, state } from "../core/context.js";
import { DATA } from "../core/data.js";
import { $, btn, dialog, esc } from "../core/dom.js";
import { exName, t, tKey } from "../core/i18n.js";
import { activeSession, motion, moveVariants } from "../core/session.js";
import { cancelTimer, tickTimers } from "./timers.js";

export let todayMode;
export function selectFigure() {
  if (document.documentElement.dataset.figure===state.figure) return;
  document.documentElement.dataset.figure=state.figure;
  if ("serviceWorker" in navigator && location.protocol!=="file:") {
    navigator.serviceWorker.ready.then(reg=>reg.active?.postMessage({figure:state.figure})).catch(()=>{});
  }
}

function syncStageStatus(wrap,code,mode) {
  const unavailable=state.figure==="female" && !motion?.has(code,mode) && !hasArt(code,mode);
  wrap.dataset.figure=state.figure;
  if (unavailable) wrap.dataset.unavailable="true";
  else delete wrap.dataset.unavailable;
  let status=$('small[role="status"]',wrap);
  if (unavailable) {
    if (!status) {
      status=document.createElement("small");
      status.setAttribute("role","status");
      $(".stage",wrap)?.insertAdjacentElement("afterend",status);
    }
    status.textContent=t("Female motion and Form are unavailable for this variation.");
  } else status?.remove();
}

export function refreshFigure() {
  selectFigure();
  for (const b of document.querySelectorAll('[data-action="figure"]'))
    b.setAttribute("aria-pressed",b.dataset.value===state.figure);
  for (const wrap of document.querySelectorAll(".stageWrap")) {
    const {code,mode,view,side,hold}=wrap.dataset;
    if (view==="video") {
      syncStageStatus(wrap,code,mode);
      $(".stageBar",wrap).innerHTML=stageBarHtml(code,mode,"video");
      if ($(".stageFallback",wrap)) mountVideo(wrap);
      continue;
    }
    const host=wrap.parentNode;
    clearVideo(wrap);
    wrap.outerHTML=stage(code,mode,wrap.dataset.unavailable ? todayMode : view,side,hold);
    mountStages(host);
  }
}
window.addEventListener("pageshow",e=>{
  if (e.persisted) mountStages(dialog.open ? dialog : $("main"));
});
function formArt(id,variant) {
  const still=motion?.formStill(id,variant);
  if (still) return {hold:still};
  if (state.figure==="male") return DATA.art?.[id==="E11" ? id+"-"+variant : id];
}

function missingForm(unavailable) {
  const message=unavailable ? "Female preview unavailable" : "Form image unavailable";
  return `<div class="figureMissing" data-renderer="unavailable">${esc(t(message))}</div>`;
}

function formHtml(id,variant) {
  const art=formArt(id,variant);
  const src=art?.hold || art?.start;
  if (!src) return missingForm(state.figure==="female");
  // Original studio coordinates are based on a 420 by 240 illustration.
  const gradients=art.glow?.map(([x,y,w,h,color])=>{
    const rgb=color==="accent" ? "251,113,84" : "45,212,191";
    return `radial-gradient(ellipse ${w/420*100}% ${h/240*100}% at ${x/420*100}% ${y/240*100}%,rgba(${rgb},.26),rgba(${rgb},0))`;
  });
  return `<img class="formStill" data-renderer="illustrated" data-form-src="${esc(src)}" src="${esc(src)}" alt="${esc(exName(id))}">`
    + (gradients ? `<span class="formGlow" aria-hidden="true" style="background:${gradients.join(",")}"></span>` : "");
}
document.addEventListener("error",event=>{
  const img=event.target;
  if (!img.matches?.(".stage img.formStill")) return;
  img.parentElement.querySelector(".formGlow")?.remove();
  img.outerHTML=missingForm(false);
},true);
function supportsMotion(id,variant) {
  return !!motion?.has(id,variant);
}

export function mountStages(root) {
  const wrap = $(".stageWrap",root);
  if (wrap && (!dialog.open || root===dialog)) mountMotion(wrap);
}

export function mountMotion(wrap,fade=false) {
  const {code,mode,view} = wrap.dataset;
  if (view==="motion" && motion?.has(code,mode)) {
    motion.mount(wrap,()=>mountLocalMode(wrap,"form"),fade);
  }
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
  motion?.suspend(true);
  pauseEmbeds();
};
export function hasArt(id,variant = "full-reach") {
  const art=formArt(id,variant);
  return !!(art?.hold || art?.start);
}

function stageBarHtml(id,variant,view) {
  const artOk = hasArt(id,variant);
  const v = videoSpec(id,variant);
  const seg = (k,lbl) => btn(esc(lbl),"stageView",k,"segBtn",`aria-pressed="${view===k}"`);
  const tabs = `<div class="stageModes" role="group" aria-label="${esc(t("Display mode"))}">${artOk ? seg("form",tKey("stage.form","Form")) : ""}${supportsMotion(id,variant) ? seg("motion",t("Motion")) : ""}${seg("video",t("Video"))}</div>`;
  const varBtn = id === "E11" ? btn("⇄ "+esc(variant === "heel-tap" ? t("W2 Heel-Tap") : t("W3 Full Reach")),"variant","","auxBtn",`aria-label="${esc(t("Switch exercise variation"))}"`) : "";
  const tools = view === "motion"
    ? `<div class="stageAux">${varBtn}${btn(stageIcons.pause,"pause","","auxBtn",`data-paused="false" aria-pressed="false" aria-label="${esc(t("Pause animation"))}"`)}${btn('<span class="speedVal">1×</span>',"speed","","auxBtn speedBtn",`data-speed="1" aria-pressed="false" aria-label="${esc(t("Toggle speed"))}"`)}</div>`
    : view === "video"
      ? `<div class="stageAux">${varBtn}${btn(stageIcons.replay,"replay","","auxBtn",`aria-label="${esc(t("Replay clip"))}"`)}<a class="auxLink" href="https://www.youtube.com/watch?v=${v.id}&amp;t=${v.start || 0}s" target="_blank" rel="noopener">YouTube ↗</a></div>`
      : `<div class="stageAux">${varBtn || (artOk ? `<span class="muted" style="font-size:11.5px">${esc(id==="S04" && variant.startsWith("hover-") ? t("Alternate 5s heel hovers") : v.clipLabel || t("Studio pose"))}</span>` : "")}</div>`;
  return tabs + tools;
}

function mirrorMedia(id,variant,view,side) {
  if (!side || view==="video") return false;
  const artKey = id==="E11" ? id+"-"+variant : id;
  const working = view==="form" && !motion?.formStill(id,variant)
    ? state.figure==="male" && DATA.art?.[artKey]?.workingSide
    : motion?.workingSide?.(id,variant,view==="form");
  return !!working && side!==working[0].toUpperCase();
}

export function stage(id,variant,view,side,hold="") {
  variant ??= motion?.defaultVariant(id) ?? (id==="E11" ? "full-reach" : "preview");
  const clip = supportsMotion(id,variant);
  if (!clip && view!=="video") view="form";
  const mode = view || (clip && !matchMedia("(prefers-reduced-motion: reduce)").matches || !hasArt(id,variant) ? "motion" : "form");
  const unavailable=state.figure==="female" && !clip && !hasArt(id,variant);
  const mirror = mirrorMedia(id,variant,mode,side);
  return `<div class="stageWrap${mirror ? " mirrored" : ""}" data-figure="${state.figure}" data-hold="${Number(hold)||0}" ${unavailable ? 'data-unavailable="true"' : ""} data-code="${id}" data-mode="${variant}" data-view="${mode}" data-side="${side || ""}" data-label="${esc(exName(id))}">
    <div class="stage${mode==="video" ? " videoActive" : ""}" data-code="${id}" data-mode="${variant}">
      ${mode==="form" ? formHtml(id,variant) : ""}
    </div>
    ${unavailable ? `<small role="status">${esc(t("Female motion and Form are unavailable for this variation."))}</small>` : ""}
    <small>${esc(t("Video loads an external YouTube player."))}</small>
    <div class="stageBar">${stageBarHtml(id,variant,mode)}</div>
  </div>`;
}

export function videoSpec(id,variant) {
  const ex = DATA.exercises[id];
  return variant === "heel-tap" && ex.videoHeelTap || ex.video;
}

export function externalVideo(v) {
  return `<a href="https://www.youtube.com/watch?v=${v.id}&amp;t=${v.start || 0}s" target="_blank" rel="noopener">${esc(t("Open YouTube ›"))}</a>`;
}

function mountVideo(wrap) {
  clearVideo(wrap);
  const {code,mode} = wrap.dataset;
  const v = videoSpec(code,mode);
  const box = $(".stage",wrap);
  box.classList.add("videoActive");
  wrap.dataset.view = "video";
  $(".stageBar",wrap).innerHTML = stageBarHtml(code,mode,"video");
  if (location.protocol === "file:" || navigator.onLine === false) {
    box.innerHTML = `<div class="stageFallback"><p>${esc(location.protocol === "file:" ? t("Inline video requires HTTPS") : t("Offline — video unavailable"))}</p><div class="row" style="justify-content:center">${externalVideo(v)}${supportsMotion(code,mode) ? btn(esc(t("Use Motion")),"stageView","motion","chip") : hasArt(code,mode) ? btn(esc(t("Use Form")),"stageView","form","chip") : ""}</div></div>`;
    return;
  }
  const url = `https://www.youtube-nocookie.com/embed/${v.id}?start=${v.start || 0}&end=${v.end}&autoplay=1&playsinline=1&rel=0&enablejsapi=1&origin=${encodeURIComponent(location.origin)}`;
  box.innerHTML = `<iframe title="${esc(v.title)}" src="${esc(url)}" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; fullscreen" allowfullscreen></iframe>`;
}

export function mountLocalMode(wrap,view) {
  const {code,mode} = wrap.dataset;
  if (view==="motion" && !supportsMotion(code,mode)) view="form";
  const from = wrap.dataset.view;
  motion?.release(wrap,view==="form");
  pauseEmbeds(wrap);
  const box = $(".stage",wrap);
  box.classList.remove("videoActive");
  syncStageStatus(wrap,code,mode);
  wrap.dataset.view = view;
  wrap.classList.toggle("mirrored",mirrorMedia(code,mode,view,wrap.dataset.side));
  // A released video may still be fading over the newly selected Form.
  for (const child of [...box.children]) if (!child.matches(".motionLayer.fading")) child.remove();
  if (view==="form") box.insertAdjacentHTML("afterbegin",formHtml(code,mode));
  $(".stageBar",wrap).innerHTML = stageBarHtml(code,mode,view);
  mountMotion(wrap,from==="form");
}
export const stageActions = {
  pause(_,b) { motion?.toggle(b.closest(".stageWrap"),"pause"); },
  speed(_,b) { motion?.toggle(b.closest(".stageWrap"),"speed"); },
  stageView(view,b) {
    const wrap = b.closest(".stageWrap");
    if (!wrap) return;
    if (view!=="video" && !wrap.closest("dialog")) todayMode=view;
    if (wrap.dataset.view === view) return;
    if (view === "video") mountVideo(wrap);
    else mountLocalMode(wrap,view);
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
    mountLocalMode(wrap,wrap.dataset.view);
  },
  replay(_,b) {
    const wrap = b.closest(".stageWrap");
    if (wrap) mountVideo(wrap);
  }
};
