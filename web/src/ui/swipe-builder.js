import { effects, live, state } from "../core/context.js";
import { DATA } from "../core/data.js";
import { $, btn, dialog, esc } from "../core/dom.js";
import { countLabel, exField, exName, t } from "../core/i18n.js";
import { flexionSensitive, localDay } from "../core/rules.js";
import { activeSession, canChooseSessions, currentRound, motion, replayRound, roundKey } from "../core/session.js";
import { context, save } from "../core/store.js";
import { autoFill, moveDuration, picker, swipeDuration, swipeKey, swipeMove } from "../core/swipe.js";
import { nativeBridge } from "../io/native.js";
import { voice } from "../io/voice.js";
import { compactRx, todayActions } from "../views/today.js";
import { autoActions, stopAuto } from "./auto-session.js";
import { sheetGen } from "./sheets.js";
import { mountStages, stage } from "./stage.js";
import { enableSound, formatTime } from "./timers.js";

export async function startSwipe(moves,targetMin,auto) {
  const token = sheetGen;
  if (auto) { enableSound(); voice.unlock(); }
  const safe = flexionSensitive(context()) ? moves.filter(m=>m.id!=="E03") : moves;
  if (!safe.length || !canChooseSessions()) return;
  const baseKey = swipeKey(safe);
  let round = currentRound(baseKey,state.swipeSession);
  while (live.today.events.some(e=>e.k==="session" && e.src==="mobility" &&
    e.meta?.key===roundKey(baseKey,round))) {
    if (round>=99) return;
    round++;
  }
  const next = {date:localDay(),targetMin,moves:safe,baseKey,round};
  await save({training:true,guided:"standard",prefs:{swipeSession:next},edit(){
    if (token!==sheetGen) throw new DOMException("","AbortError");
  }});
  if (token!==sheetGen || !canChooseSessions()) return;
  state.swipeSession = next;
  if (round) replayRound[baseKey] = round;
  todayActions.choose("swipe");
  if (activeSession().id==="swipe" && auto) return autoActions.startAuto();
}

function card(id,next) {
  const move = swipeMove(id,motion), ex = DATA.exercises[id];
  const poster = next && motion?.poster(next,motion.defaultVariant(next));
  const time = formatTime(moveDuration(move));
  return `<div class="swipeStack">${poster ? `<img src="${esc(poster)}" alt="">` : ""}
    <div class="swipeCard">
      ${stage(id,move.variant,"auto",null,move.hold)}
      <div class="spread row"><span class="riskPill">${esc(exField(ex,"category"))}</span><b>~${time}</b></div>
      <div class="spread row"><strong>${esc(exName(id))}</strong><small>${compactRx(move)}</small></div>
      <small>${esc(exField(ex,"cueShort"))}</small>
      <b class="stamp" aria-hidden="true" data-add="${esc(t("ADD"))} · +${time}"></b>
    </div></div>`;
}

function dragCard(card,commit,onFly) {
  const stamp = $(".stamp",card);
  card.onpointerdown = e => {
    if (!e.isPrimary || e.button || e.target.closest("button")) return;
    if (e.pointerType==="mouse") e.preventDefault();
    card.setPointerCapture(e.pointerId);
    let locked = false;
    card.onpointermove = p => {
      if (p.pointerId!==e.pointerId) return;
      const dx = p.clientX-e.clientX, distance = Math.abs(dx);
      if (!locked && (distance<=10 || distance<=Math.abs(p.clientY-e.clientY))) return;
      locked = true;
      card.style.transition = "none";
      card.style.transform = `translateX(${dx}px) rotate(${dx*.04}deg)`;
      stamp.textContent = dx>0 ? stamp.dataset.add : t("SKIP");
      stamp.style.left = dx>0 ? "20px" : "auto";
      stamp.style.right = dx>0 ? "auto" : "20px";
      stamp.style.color = dx>0 ? "var(--teal)" : "var(--danger)";
      stamp.style.opacity = Math.min(1,distance/84);
    };
    card.onpointerup = card.onpointercancel = p => {
      if (p.pointerId!==e.pointerId) return;
      card.onpointermove = card.onpointerup = card.onpointercancel = null;
      card.style.transition = "";
      const dx = p.clientX-e.clientX, distance = Math.abs(dx), dt = p.timeStamp-e.timeStamp;
      if (locked && p.type==="pointerup" && (distance>84 || distance>30 && dt>0 && distance/dt>.6)) {
        const done = () => { onFly(false); if (card.isConnected) commit(dx>0 ? "like" : "skip"); };
        if (matchMedia("(prefers-reduced-motion: reduce)").matches) return done();
        onFly(true);
        card.onpointerdown = null;
        card.style.transform = `translateX(${dx>0 ? 130 : -130}%)`;
        setTimeout(done,180);
      } else {
        card.style.transform = "";
        stamp.style.left = stamp.style.right = "";
        stamp.style.opacity = 0;
      }
    };
  };
}

export function swipeBuilder() {
  if (!canChooseSessions()) return;
  stopAuto();
  const deck = picker(context());
  let targetMin = 8, focus = "", flying = false;
  effects.sheet(t("Swipe Builder"),`<div class="swipeBuilder">
    <div role="status"></div><div class="swipeMeter"><div></div></div><div></div></div>`);
  const root = $(".swipeBuilder",dialog);
  $("#sheetTitle",dialog).insertAdjacentHTML("afterend",`<span class="riskPill">${esc(t("Experimental"))}</span>`);
  const button = (label,value,disabled,cls="",attrs="") => btn(label,"pick",value,cls,disabled ? "disabled" : attrs);
  const pill = (label,value,selected) => button(esc(label),value,false,"chip",`aria-pressed="${selected}"`);
  function draw() {
    const moves = deck.picks(motion), remaining = deck.remaining(focus);
    const [id,next] = remaining, time = swipeDuration(moves), target = targetMin*60;
    const ready = time>=target-30;
    const fill = ready ? [] : autoFill(moves,remaining,target);
    const bar = $(".swipeMeter div",root);
    bar.style.width = Math.min(100,100*time/target)+"%";
    bar.style.background = ready ? "var(--teal)" : "var(--muted)";
    root.firstElementChild.textContent = formatTime(time)+" / "+formatTime(target)+" · "+countLabel(moves.length,"move")+
      (ready ? " · "+t("Target reached!") : "");
    const active = document.activeElement?.closest('.swipeBuilder button')?.dataset.value;
    motion?.release(root);
    root.lastElementChild.innerHTML = `<div class="wrap">
      ${[5,8,10].map(n=>pill(t("{n} min",{n}),n,n===targetMin)).join("")}</div>
      <div class="wrap">${Object.entries({"":t("All"),E:t("Back & Hips"),U:t("Desk & Neck"),S:t("Legs & Knees")})
        .map(([code,label])=>pill(label,code,focus===code)).join("")}</div>
      ${id ? card(id,next) : `<p>${esc(t("You’ve seen every move here."))}</p>
        ${deck.history.some(h=>h.action==="skip" && h.id.startsWith(focus)) ? button(esc(t("Review skipped")),"review") : ""}
        ${focus ? button(esc(t("Switch to All")),"") : ""}`}
      <div class="row">${button(esc(t("Undo")),"undo",!deck.history.length)}
        ${button("← "+esc(t("Skip")),"skip",!id)}${button(esc(t("Add"))+" →","like",!id,"primary")}
        ${button(esc(t("Auto-fill")),"fill",!fill.length)}</div>
      <div class="swipeTray">${moves.length ? moves.map(m=>button(esc(exName(m.id))+" ×",m.id,false,"chip",
        `aria-label="${esc(t("Remove {name}",{name:exName(m.id)}))}"`)).join("") : esc(t("Swipe right to add, left to skip."))}</div>
      <div class="two">${button(esc(t("Start Routine")),"manual",!moves.length)}
        ${button(esc(t("Start Auto")),"auto",!moves.length,"primary")}</div>`;
    mountStages(dialog);
    if (active!=null || !dialog.contains?.(document.activeElement)) {
      const start = '[data-value="auto"]:enabled,[data-value="manual"]:enabled';
      const fallback = active==="fill" ? start : /^[ESU]\d\d$/.test(active) ?
        '.swipeTray button,[data-value="like"]:enabled' :
        '[data-value="like"]:enabled,[data-value="review"]:enabled,'+start;
      ($(`[data-value="${active}"]:enabled`,root) || $(fallback,root) || $(".dismiss",dialog))?.focus?.({preventScroll:true});
    }
    if (id) dragCard($(".swipeCard",root),act,v=>{ flying = v; });
    root.onclick = e => {
      const b = e.target.closest('[data-action="pick"]');
      if (b && !b.disabled && !flying) act(b.dataset.value);
    };
    function act(value) {
      if (flying) return;
      if (!canChooseSessions()) return effects.navigate("Today");
      if (value==="manual" || value==="auto")
        return startSwipe(moves,targetMin,value==="auto")?.catch(err=>{
          if (err.name!=="AbortError") effects.toast(t(err.message));
        });
      if (value==="like" || value==="skip") {
        deck.decide(id,value);
        nativeBridge.haptic("tick");
      } else if (value==="undo") {
        const last = deck.undo();
        if (last && !last.startsWith(focus)) focus = last[0];
      } else if (value==="review") deck.restore("skip",focus);
      else if (value==="fill") fill.forEach(code=>deck.decide(code,"like"));
      else if (+value) targetMin = +value;
      else if (value.length<2) focus = value;
      else deck.restore("like",value);
      draw();
    }
  }
  dialog.onkeydown = e => {
    if (e.repeat && (e.key==="Enter" || e.key===" ") && e.target.closest('[data-action="pick"]'))
      return e.preventDefault();
    if (flying || e.ctrlKey || e.metaKey || e.altKey || e.target.matches("input,select,textarea,[contenteditable]")) return;
    const key = e.key.length===1 ? e.key.toLowerCase() : e.key;
    const action = {ArrowLeft:"skip",ArrowRight:"like",z:"undo",Backspace:"undo"}[key];
    const target = action && $(`[data-value="${action}"]:enabled`,root);
    if (target) { e.preventDefault(); target.click(); }
  };
  draw();
}
