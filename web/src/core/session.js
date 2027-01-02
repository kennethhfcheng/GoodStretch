import { effects, practice, state } from "./context.js";
import { DATA } from "./data.js";
import { usesYoutube, validRound, validSafetyAck } from "./model.js";
import { checkInLimit, dailyCard, flexionSensitive, localDay, planToday, quickCard, quickRoutines, racketCard, skiCard } from "./rules.js";
import { prescribedSeconds } from "./prescription.js";
import { stretchSeconds, timedMove } from "./stretch-builder.js";
import { sequence, swipeDuration, swipeKey } from "./swipe.js";
import { cardTitle } from "./i18n.js";
import { context, newEvent, record } from "./store.js";

export const motion = window.StretchMotion;
export const replayRound = {}, moveVariants = {};

export function clearReplayRounds() {
  for (const key of Object.keys(replayRound)) delete replayRound[key];
}

export function currentRound(baseKey,swipe) {
  const round = replayRound[baseKey] || (swipe?.baseKey===baseKey && swipe.date===localDay() && swipe.round);
  return validRound(round) ? round : 0;
}

export const roundKey = (baseKey,round) => validRound(round) ? `${baseKey}-r${round}` : baseKey;

export function canChooseSessions() {
  const first = planToday(context())[0];
  return validSafetyAck(state.safetyAck) && !!first.src && !first.caution;
}

export async function chooseCheckInLimit(choice) {
  const ctx = context();
  const limit = checkInLimit(ctx.latestAssessment,ctx.limitDecision,ctx.date);
  if (!limit || ctx.storageSafetyHold || !["accept","ignore"].includes(choice) || limit.date !== localDay()) return;
  const limitDecision = {date:limit.date,reportKey:limit.reportKey,choice,decidedAt:Date.now()};
  const prefs = {limitDecision};
  if (choice === "accept" || limit.choice === "ignore") prefs.swipeSession = null;
  await record([],[],prefs,null,true);
  if (choice === "ignore" || limit.choice === "ignore") {
    practice.selection = practice.completed = null;
    practice.activeSide = "L";
  }
}

function customRoutine(id) {
  if (!id?.startsWith("custom:")) return;
  const match=r=>r && "custom:"+r.id===id;
  return match(practice.generated) ? practice.generated : state.stretchRoutines.find(match);
}
export function reconcileRoutine() {
  const id=practice.selection || practice.completed?.id;
  if (!id?.startsWith("custom:") || customRoutine(id)) return false;
  practice.selection=practice.completed=null;
  practice.missing=true;
  effects.cancelGuidance();
  return true;
}

export function swipeCard(ctx) {
  const saved = ctx.swipeSession;
  if (saved?.date!==localDay() || !Array.isArray(saved.moves) || !validSafetyAck(ctx.safetyAck)) return;
  const ids = saved.moves.map(m=>m?.id);
  if (!ids.every(id=>typeof id==="string" && Object.hasOwn(DATA.exercises,id))) return;
  // Recreate prescriptions from the catalog, never trust persisted markup or variants.
  const moves = sequence(ids.filter(id=>id!=="E03" || !flexionSensitive(ctx)),motion);
  if (!moves.length) return;
  const card = {id:"swipe",src:"mobility",moves,minutes:Math.max(1,Math.round(swipeDuration(moves)/60))};
  return {...card,title:cardTitle(card),baseKey:swipeKey(moves)};
}

function checkedMoves(saved,records,moves,src,key,round,date) {
  return moves.map((m,i) => records.some(e => e.k === "move" && e.meta.index === i && e.ref === m.id)
    || !round && src === "posture" && saved.postureChecked?.[date]?.includes(m.id)
    || !round && src === "lb" && saved.checkedMoves?.[key]?.includes(m.id));
}

export function activeSession() {
  reconcileRoutine();
  const ctx = context(), cards = planToday(ctx);
  if (!cards[0].src) return {safety:true,...cards[0]};
  if (practice.missing && !cards[0].caution && !practice.selection) return {safety:true,id:"missing"};
  const done = ctx.events.filter(e => e.k === "session" && e.src === "lb" && e.meta?.day).at(-1);
  const swipe = practice.selection==="swipe" && swipeCard(ctx);
  const disabled = practice.selection==="swipe" && !swipe ||
    practice.selection === "ski" && ctx.sportPacks?.ski !== true ||
    practice.selection === "tennis" && ctx.sportPacks?.racket !== true;
  const replayCaution = !!(cards[0].caution && done && practice.selection === "lb-done");
  const chosen = !disabled && (replayCaution || !cards[0].caution) && practice.selection;
  const id = chosen || cards[0].id;
  if (done && !chosen && id === "lb") return {completedDay:done.meta.day,cards,card:cards[0]};
  const dayNum = id === "lb-done" && done ? done.meta.day : state.currentDay;
  if (done && id !== "lb") {
    const lower = cards.find(c => c.id === "lb");
    if (lower) Object.assign(lower,{id:"lb-done",title:"Day "+done.meta.day+" ✓",completed:true});
  }
  const week = DATA.weeks.find(w => dayNum >= w.days[0] && dayNum <= w.days[1]) || DATA.weeks[0];
  const presets = {
    swipe,
    lb:dailyCard(ctx),
    "lb-done":{id:"lb-done",src:"lb",title:"Day "+dayNum+" · Replay",gentle:cards[0].caution ? true : !!done?.meta?.gentle,
      replayDay:dayNum,...(cards[0].caution ? {caution:true} : {})},
    ski:ctx.sportPacks?.ski && skiCard(ctx),
    tennis:ctx.sportPacks?.racket && racketCard(),
    gentle:{src:"lb",title:"Gentle Day · ~8 min",gentle:true}
  };
  const custom = chosen && customRoutine(chosen);
  const card = custom ? {id,src:"custom",title:custom.name,moves:custom.moves,useYoutubeInAuto:usesYoutube(custom)} :
    (id==="lb-done" && presets[id]) || cards.find(c => c.id === id) || presets[id] ||
    (quickRoutines.some(r=>r.id===id) ? quickCard(id,ctx) : cards[0]);
  const src = card.src;
  const gentle = !!card.gentle;
  const baseKey = src === "lb" ? `${gentle ? "g" : "d"}-${dayNum}` : src === "ski" ? card.phase : card.baseKey || card.id || id;
  const round = currentRound(baseKey,card.id==="swipe" && ctx.swipeSession);
  const key = roundKey(baseKey,round);
  const flexion = flexionSensitive(ctx);
  const moves = (card.moves || (gentle ? DATA.gentleDay : week).moves).map(m => {
    if (custom) return timedMove(m.id==="E03" && flexion ? {...m,id:"E01",video:undefined} : m);
    if (typeof m !== "string" && !(m.id === "E03" && flexion)) return m;
    const code = typeof m === "string" ? m : "E01";
    const ex = DATA.exercises[code];
    const {hold=ex.defaultHold,variant=motion?.defaultVariant(code)} = card.holds?.[code] || {};
    const side = ["E05","E06","E12","U03","S02","S06"].includes(code) ? "/side" : "";
    const rx = hold > 10 ? `1 × ${hold}s` : "1 × 8 reps";
    return {id:code,hold,variant,rest:ex.defaultRest,rx:rx+side};
  });
  const records = ctx.events.filter(e => e.src === src && e.meta?.key === key);
  const checked = checkedMoves(state,records,moves,src,key,round,ctx.date);
  let index = state.positions[key] ?? Math.max(0,checked.findIndex(v => !v));
  if (practice.auto?.key===key) index = practice.auto.index;
  if (index >= moves.length) index = 0;
  const move = moves[index];
  const defaultVariant = move.variant ?? motion?.defaultVariant(move.id) ?? "unscheduled";
  const variant = move.id === "E11" ? (moveVariants[key] || defaultVariant) : defaultVariant;
  return {cards,card,id:card.id || id,key,baseKey,src,moves,move,index,checked,variant,gentle,dayNum,
    complete:records.some(e => e.k === "session")};
}

// Manual and hands-free completion share one transaction and one in-flight guard.
let logging = false;
export async function finishMove(s) {
  if (logging || s.safety || s.completedDay || s.complete || s.checked[s.index]) return;
  const current=activeSession();
  if (current.key!==s.key || current.index!==s.index || current.move?.id!==s.move.id) return;
  const {move,src,index,key,gentle} = s;
  const routineId=src==="custom" && s.id.slice(7)!==practice.generated?.id ? s.id.slice(7) : undefined;
  // Either storage backend may hold the last unchecked index. Keep enough
  // information on each move to finish the session during recovery.
  const seconds = src==="custom" ? stretchSeconds(s.moves) : swipeDuration(s.moves);
  const session = {key,total:s.moves.length,title:s.card.title,gentle,day:src==="lb" ? s.dayNum : undefined};
  const rows = [newEvent("move",src,move.id,{...session,sessionRef:s.id,sessionSeconds:seconds,
    index,hold:move.hold,seconds:prescribedSeconds(move),routineId})];
  const day = state.currentDay, prefs = {};
  let left;
  // Build the local proposal, then recompute against active records under the
  // write lock. A sibling may have logged or undone any other index.
  function completeMove(saved,records) {
    const checked = records ? checkedMoves(saved,records,s.moves,src,key,key!==s.baseKey,rows[0].date) : [...s.checked];
    checked[index] = true;
    left = checked.filter(done=>!done).length;
    rows.length = 1;
    delete prefs.positions;
    delete prefs.currentDay;
    if (!left) {
      rows.push(newEvent("session",src,s.id,{...session,seconds},rows[0].date));
      if (src==="lb" && !s.card.replayDay && day===saved.currentDay) prefs.currentDay = Math.min(30,day+1);
    } else {
      let next = (index+1)%s.moves.length;
      while (checked[next]) next = (next+1)%s.moves.length;
      prefs.positions = {...saved.positions,[key]:next};
    }
  }
  completeMove(state);
  logging = true;
  try { await record(rows,[],prefs,null,true,undefined,undefined,completeMove); }
  finally { logging = false; }
  return {rows,left,day};
}

export function celebrate(s) {
  practice.selection = null;
  practice.completed = {date:localDay(),key:s.key,baseKey:s.baseKey,id:s.id,day:s.src==="lb" ? s.dayNum : null};
  if (s.id==="swipe") practice.completed.swipeSession = state.swipeSession;
}
