import { effects, state } from "../core/context.js";
import { DATA } from "../core/data.js";
import { $, btn, copy, dialog, esc, icon } from "../core/dom.js";
import { exField, exName, exSwap, routineField, rxLabel, t } from "../core/i18n.js";
import { validSafetyAck } from "../core/model.js";
import { quickRoutines } from "../core/rules.js";
import { activeSession, canChooseSessions } from "../core/session.js";
import { clearVideo, externalVideo, mountStages, videoSpec } from "./stage.js";

export let sheetGen = 0, swipeClosedAt = -Infinity;
export function closeSheet(gen) {
  if (typeof gen === "number" && gen !== sheetGen) return;
  if (!dialog.open || !validSafetyAck(state?.safetyAck)) return;
  const closing = ++sheetGen;
  const swipe = $(".swipeBuilder",dialog);
  if (swipe) swipeClosedAt = performance.now();
  dialog.onkeydown = null;
  if ($(".stage",dialog)) clearVideo();
  dialog.classList.remove("dragging");
  const toastEl = $("#toast");
  if (toastEl) document.body.append(toastEl);
  dialog.close();
  // Keep the sheet painted through its discrete exit, even after close().
  let fallback;
  function cleanup(event) {
    if (event && (event.target !== dialog || event.propertyName !== "transform")) return;
    clearTimeout(fallback);
    dialog.removeEventListener?.("transitionend",cleanup);
    if (closing !== sheetGen || dialog.open) return;
    dialog.style.transform = "";
    dialog.innerHTML = "";
    // Hidden-sheet taps can arrive a full transition after the close request.
    if (swipe) swipeClosedAt = performance.now();
  }
  if (!window.matchMedia || window.matchMedia("(prefers-reduced-motion: reduce)").matches || dialog.classList.contains("welcome")) cleanup();
  else {
    dialog.addEventListener("transitionend",cleanup);
    fallback = setTimeout(cleanup,180);
  }
  if (!dialog.open) mountStages($("main"));
}

export function dismissSheet() {
  const skip = $("#dailyWelcome [data-action=skipWelcome]",dialog);
  if (skip) skip.click();
  else closeSheet();
}

export function sheet(title,html,kind = "") {
  const required = !validSafetyAck(state?.safetyAck);
  if (required && kind!=="onboarding") return;
  sheetGen++;
  effects.cancelAutoLaunch();
  dialog.onkeydown = null;
  clearVideo();
  dialog.classList.remove("dragging");
  dialog.style.transform = "";
  const toastEl = $("#toast");
  if (toastEl) document.body.append(toastEl);
  dialog.classList.toggle("welcome",!!kind);
  const grab = kind ? "" : '<div class="sheetGrab" aria-hidden="true"><span></span></div>';
  dialog.innerHTML = `${grab}<div class="row spread sheetHead"><h2 id="sheetTitle">${copy(title)}</h2>
    ${required || kind==="daily" ? "" : btn(icon("Close"),"close","","dismiss",`aria-label="${esc(t("Close"))}"`)}</div>${html}`;
  if (kind==="onboarding") $(".sheetHead",dialog).append($(".welcomeLang",dialog));
  if (!dialog.open) dialog.showModal();
  if (toastEl && !toastEl.hidden) dialog.append(toastEl);
  dialog.scrollTop = 0;
  mountStages(dialog);
}
(() => {
  const dlg = document.querySelector("dialog");
  if (!dlg) return;
  dlg.addEventListener("cancel",e => { e.preventDefault(); dismissSheet(); });
  let drag = null;
  dlg.addEventListener("touchstart",e => {
    if (!dlg.open || dlg.classList.contains("welcome") || !validSafetyAck(state?.safetyAck) || e.touches.length !== 1) return;
    if (!e.target.closest(".sheetGrab,.sheetHead") || e.target.closest("button,a,input,select,textarea")) return;
    const t = e.touches[0], now = performance.now();
    drag = {x0:t.clientX,y0:t.clientY,t0:now,lastY:t.clientY,prevY:t.clientY,lastT:now,prevT:now,active:false,dy:0};
  },{passive:true});
  dlg.addEventListener("touchmove",e => {
    if (!drag || e.touches.length !== 1) return;
    const t = e.touches[0], rawDy = t.clientY - drag.y0, dx = t.clientX - drag.x0;
    if (!drag.active) {
      if (Math.abs(rawDy) < 6 && Math.abs(dx) < 6) return;
      if (Math.abs(dx) > Math.abs(rawDy)) { drag = null; return; }
      drag.active = true;
      dlg.classList.add("dragging");
    }
    e.preventDefault();
    const now = performance.now();
    drag.prevY = drag.lastY;
    drag.prevT = drag.lastT;
    drag.lastY = t.clientY;
    drag.lastT = now;
    drag.dy = rawDy;
    const offset = rawDy < 0 ? Math.max(-28,rawDy * 0.22) : rawDy;
    dlg.style.transform = `translateY(${offset.toFixed(1)}px)`;
  },{passive:false});
  const finishDrag = cancel => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (!d.active) return;
    dlg.classList.remove("dragging");
    const dt = Math.max(1,d.lastT - d.prevT);
    const totalDt = Math.max(1,performance.now() - d.t0);
    const vel = Math.max((d.lastY - d.prevY) / dt,d.dy / totalDt);
    if (!cancel && (d.dy > 90 || (d.dy > 24 && vel > 0.5))) {
      dlg.style.transform = "translateY(100%)";
      closeSheet();
    } else {
      dlg.style.transform = "";
    }
  };
  dlg.addEventListener("touchend",() => finishDrag(false),{passive:true});
  dlg.addEventListener("touchcancel",() => finishDrag(true),{passive:true});
})();
export function instructions(ex,active = "How to",variant) {
  const v = videoSpec(ex.id,variant);
  const swap = exSwap(ex,state.sensitivity);
  const cues = [exField(ex,"target"),...exField(ex,"cues"),exField(ex,"breathing"),exField(ex,"primer")];
  const topics = {
    "How to":[...new Set(cues.filter(Boolean))].map(c=>`<p>${copy(c)}</p>`).join("") +
      `<p><b>${esc(t("Avoid"))}</b> · ${copy(exField(ex,"mistake"))}</p>`,
    "Make it easier":copy(exField(ex,"regression"))+(swap ? `<p>${copy(swap)}</p>` : "")
  };
  if (v) topics["Video source"] = `${esc(v.title)} · ${esc(v.channel)} · ${esc(v.clipLabel)}<p>${externalVideo(v)}</p>`
    + (ex.deepDive?.id ? `${esc(ex.deepDive.title)} · ${externalVideo(ex.deepDive)}` : "");
  return Object.entries(topics).map(([key,body]) => `<details ${key === active ? "open" : ""}>
    <summary>${esc(t(key))}</summary><div class="prose">${body}</div></details>`).join("");
}

export function sessionChoices(cards) {
  const all = [...cards,...quickRoutines];
  return all.filter((card,i)=>all.findIndex(c=>c.id===card.id)===i);
}
export const sheetActions = {
  help(topic) {
    const {move,variant} = activeSession();
    const ex = DATA.exercises[move.id];
    if (!ex) return effects.sheet(move.name,move.cue ? `<p>${esc(move.cue)}</p>` : "");
    effects.sheet(exName(ex.id),`<p>${copy(rxLabel(move.rx))}</p>`+instructions(ex,topic,variant));
    $('details[open]',dialog)?.scrollIntoView({block:"nearest"});
  },
  sessions() {
    if (!canChooseSessions()) return effects.navigate("Today");
    const row = ({id,title,summary}) => btn(`<span>${esc(title)}${summary ? "<small>"+esc(summary)+"</small>" : ""}</span>${icon("ChevronRight")}`,"choose",id,"listRow");
    const packs = [];
    if (state.sportPacks?.ski) packs.push({id:"ski",title:t("Ski Prep")});
    if (state.sportPacks?.racket) packs.push({id:"tennis",title:t("Racket Sports Recovery")});
    const builder = btn(`<span>${esc(t("Swipe Builder"))} <span class="riskPill">${esc(t("Experimental"))}</span><small>${esc(t("Swipe right to build a 5–10 min routine"))}</small></span>${icon("ChevronRight")}`,"swipeBuilder","","listRow");
    effects.sheet(t("Quick Routines"),`<div class="quickGrid">${btn(esc(t("Build by Time & Area")),"buildStretch","","primary")+
      btn(esc(t("Create routine")),"editStretch")+btn(esc(t("Import JSON")),"importRoutine")}</div>`+
      state.stretchRoutines.map(r=>`<div class="customRoutineRow">${row({id:"custom:"+r.id,title:r.name})+btn(esc(t("Edit")),"editStretch",r.id,"chip")}</div>`).join("")+
      builder+quickRoutines.map(r => row({id:r.id,title:routineField(r,"title"),summary:routineField(r,"summary")})).join("")+
      `<h3>${esc(t("Daily Mobility · 30 days"))}</h3>`+row({id:"lb",title:t("Day {n}",{n:state.currentDay})})+row({id:"gentle",title:t("Gentle Day")})+
      (packs.length ? `<h3>${esc(t("Sport Packs"))}</h3>`+packs.map(row).join("") : ""));
  },
};
