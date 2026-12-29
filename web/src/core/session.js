import { practice, state } from "./context.js";
import { DATA } from "./data.js";
import { validSafetyAck } from "./model.js";
import { dailyCard, planToday, quickCard, quickRoutines, racketCard, skiCard } from "./rules.js";
import { context } from "./store.js";

export const motion = window.StretchMotion;
export const replayRound = {}, moveVariants = {};

export function canChooseSessions() {
  const first = planToday(context())[0];
  return validSafetyAck(state.safetyAck) && !!first.src && !first.caution;
}

export function activeSession() {
  const ctx = context(), cards = planToday(ctx);
  if (!cards[0].src) return {safety:true,...cards[0]};
  const done = ctx.events.filter(e => e.k === "session" && e.src === "lb" && e.meta?.day).at(-1);
  const disabled = practice.selection === "ski" && ctx.sportPacks?.ski !== true || practice.selection === "tennis" && ctx.sportPacks?.racket !== true;
  const chosen = !disabled && !cards[0].caution && practice.selection;
  const id = chosen || cards[0].id;
  if (done && !cards[0].caution && !chosen && id === "lb") return {completedDay:done.meta.day,cards};
  const dayNum = id === "lb-done" && done ? done.meta.day : state.currentDay;
  if (done && id !== "lb") {
    const lower = cards.find(c => c.id === "lb");
    if (lower) Object.assign(lower,{id:"lb-done",title:"Day "+done.meta.day+" ✓",completed:true});
  }
  const week = DATA.weeks.find(w => dayNum >= w.days[0] && dayNum <= w.days[1]) || DATA.weeks[0];
  const presets = {
    lb:dailyCard(ctx),
    "lb-done":{id:"lb-done",src:"lb",title:"Day "+dayNum+" · Replay",gentle:!!done?.meta?.gentle,replayDay:dayNum},
    ski:ctx.sportPacks?.ski && skiCard(ctx),
    tennis:ctx.sportPacks?.racket && racketCard(),
    gentle:{src:"lb",title:"Gentle Day · ~8 min",gentle:true}
  };
  const card = (id==="lb-done" && presets[id]) || cards.find(c => c.id === id) || presets[id] ||
    (quickRoutines.some(r=>r.id===id) ? quickCard(id,ctx) : cards[0]);
  const src = card.src;
  const gentle = !!card.gentle;
  const baseKey = src === "lb" ? `${gentle ? "g" : "d"}-${dayNum}` : src === "ski" ? card.phase : card.id || id;
  const round = replayRound[baseKey] || 0;
  const key = round ? `${baseKey}-r${round}` : baseKey;
  const flexion = state.sensitivity === "flexion" || ctx.latestAssessment?.trigger === "flexion";
  const moves = (card.moves || (gentle ? DATA.gentleDay : week).moves).map(m => {
    if (typeof m !== "string" && !(m.id === "E03" && flexion)) return m;
    const code = typeof m === "string" ? m : "E01";
    const ex = DATA.exercises[code];
    const {hold=ex.defaultHold,variant=motion?.defaultVariant(code)} = card.holds?.[code] || {};
    const side = ["E05","E06","E12","U03","S02","S06"].includes(code) ? "/side" : "";
    const rx = hold > 10 ? `1 × ${hold}s` : "1 × 8 reps";
    return {id:code,hold,variant,rest:ex.defaultRest,rx:rx+side};
  });
  const records = ctx.events.filter(e => e.src === src && e.meta?.key === key);
  const checked = moves.map((m,i) => records.some(e => e.k === "move" && e.meta.index === i && e.ref === m.id)
    || !round && src === "posture" && state.postureChecked?.[ctx.date]?.includes(m.id)
    || !round && src === "lb" && state.checkedMoves?.[key]?.includes(m.id));
  let index = state.positions[key] ?? Math.max(0,checked.findIndex(v => !v));
  if (index >= moves.length) index = 0;
  const move = moves[index];
  const defaultVariant = move.variant ?? motion?.defaultVariant(move.id) ?? "unscheduled";
  const variant = move.id === "E11" ? (moveVariants[key] || defaultVariant) : defaultVariant;
  return {cards,card,id:card.id || id,key,baseKey,src,moves,move,index,checked,variant,gentle,dayNum,
    complete:records.some(e => e.k === "session")};
}
