import { DATA } from "./data.js";

// Local civil dates are keys. Do calendar arithmetic at UTC midnight to avoid DST.
export function localDay(now = new Date()) {
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export function offsetDay(date, delta) {
  return new Date(Date.parse(date) + delta * 86400000).toISOString().slice(0, 10);
}

export function liftTags(name) {
  const tags = [];
  if (/squat/i.test(name)) tags.push("squat");
  if (/deadlift|dead lift|\brdl\b/i.test(name)) tags.push("hinge");
  if (tags.includes("hinge") || /(?:back|zercher|front|barbell) squat|^squat\b/i.test(name)) tags.push("axial");
  if (/bench press|^bench$/i.test(name)) tags.push("bench");
  if (/tennis|badminton|pickleball|padel|squash|racquetball/i.test(name)) tags.push("rotational");
  if (/bench|press|dip|fly|push[- ]?up|extension/i.test(name)) tags.push("push");
  if (/row|pull[- ]?up|chin[- ]?up|curl|pull[- ]?down|face pull|dead ?lift/i.test(name)) tags.push("pull");
  return tags;
}

export function isWarmup(set) {
  return set.warmup || set.type === "warmup" || set.type === "W";
}

export function recoveryTags(sets) {
  const logged = new Set();
  for (const set of sets) {
    if (isWarmup(set)) continue;
    const tags = new Set([...(set.tags || []),...liftTags(set.exercise)]);
    const lower = tags.has("squat") || tags.has("hinge");
    if (lower || tags.has("axial") || tags.has("lower")) logged.add("lower");
    if (tags.has("rotational")) logged.add("racket");
    // Deadlifts also carry a pull tag, and some leg exercises include "press" or "curl".
    if (tags.has("bench") || tags.has("upper") || (!lower && !/^(legs|cardio)$/i.test(set.category) &&
        !/leg press|leg extension|leg curl|rowing/i.test(set.exercise) && (tags.has("push") || tags.has("pull"))))
      logged.add("upper");
  }
  return logged;
}

export function skiPhase(ctx) {
  if (ctx.skiDate) {
    const days = (Date.parse(ctx.skiDate) - Date.parse(ctx.date)) / 86400000;
    return days <= 0 ? "apres" : days <= 14 ? "phase2" : "phase1";
  }
  return ctx.skiPhase || "phase1";
}

function coversAxial(e) {
  return e.k === "session" && (
    e.src === "recovery" && ["squat","recovery","apres","gentle"].includes(e.ref) ||
    e.src === "ski" && e.meta?.key === "apres" ||
    e.src === "lb" && (e.ref === "gentle" || e.meta?.gentle));
}

export const recoveryVariants = {E03:"hug-30",E06:"kneel-30"};
function recoveryHolds(moves) {
  return Object.fromEntries(moves.filter(id=>recoveryVariants[id]).map(id=>[id,{variant:recoveryVariants[id],hold:30}]));
}
export const quickRoutines = DATA.quickRoutines;
export const flexionSensitive = ctx => ctx.sensitivity==="flexion" || (ctx.latestAssessment || ctx.assessment)?.trigger==="flexion";
export function quickCard(id,ctx) {
  const routine = quickRoutines.find(r => r.id === id);
  if (id === "posture") return {...routine,moves:DATA.postureProgram.moves};
  // Both routines with a knee hug already finish with supported wall breathing.
  const flexion = flexionSensitive(ctx);
  const moves = routine.moves.filter(code => code !== "E03" || !flexion);
  if (id === "squat" && ctx.sets?.some(s => (!s.date || s.date === ctx.date) && !isWarmup(s) && /zercher/i.test(s.exercise)))
    moves.push("U03");
  return {...routine,moves,holds:recoveryHolds(moves)};
}

export function racketCard() {
  const moves = ["U03","E06","E12","E01"];
  return {id:"tennis",src:"recovery",title:"Racket Sports Recovery",moves,holds:recoveryHolds(moves)};
}

export function dailyCard(ctx) {
  const gentle = !!ctx.gentleMode;
  return {id:"lb",src:"lb",gentle,title:`Daily Mobility · Day ${ctx.currentDay || 1}${gentle ? " · Gentle" : ""}`};
}

export function skiCard(ctx) {
  const phase = skiPhase(ctx);
  return {id:"ski",src:"ski",phase,title:"Ski Prep · " + ({phase1:"Tendon",phase2:"Carve",apres:"Après"})[phase],
    moves:DATA.skiProgram.phases.find(p=>p.id===phase).moves};
}

// Persisted check-ins before v5 used ten points. Normalize once, including aliases.
export function normalizeAssessment(a) {
  if (!a || [a.backPain,a.pain,a.stiffness,a.morningStiffness].every(n=>n==null)) return a;
  const score = n => Number.isFinite(n) ? Math.max(0,Math.min(5,Math.round(n / (a.scale===5 ? 1 : 2)))) : n;
  return {...a,scale:5,backPain:score(a.backPain ?? a.pain),morningStiffness:score(a.morningStiffness ?? a.stiffness)};
}

function severity(a) {
  const row = normalizeAssessment(a);
  return Math.max(row?.backPain ?? row?.priorBackPain ?? 0,row?.morningStiffness || 0);
}
export const pauseGuidance = a => severity(a) >= 4;
export const shorterRoutine = a => severity(a) >= 3;

// The score stays in history. A choice applies to this report on one local day,
// even when an earlier check-in is still the latest or Welcome reuses its ID.
export function checkInLimit(a,decision,date = localDay()) {
  if (a?.redFlags === true || a?.redFlags?.length || !shorterRoutine(a)) return null;
  const row = normalizeAssessment(a);
  const reportKey = JSON.stringify([row.id,row.ts,row.date,row.backPain ?? row.priorBackPain,row.morningStiffness]);
  const choice = decision?.date === date && decision.reportKey === reportKey &&
    ["accept","ignore"].includes(decision.choice) ? decision.choice : null;
  return {reportKey,date,choice,kind:pauseGuidance(row) ? "pause" : "shorter"};
}

export function planToday(ctx) {
  const date = ctx.date || ctx.today || localDay();
  const a = ctx.latestAssessment || ctx.assessment || {};
  if (a.redFlags?.length || a.redFlags === true) return [{id:"safety", title:"Safety alert"}];
  if (ctx.storageSafetyHold) return [{id:"safety",title:"Storage safety hold",storageHold:true}];
  const limit = checkInLimit(a,ctx.limitDecision,date);
  if (limit?.kind === "pause" && limit.choice !== "ignore") return [{id:"pause",title:"Guided exercise paused"}];
  if (ctx.safetyAck?.mode === "tracking_only") return [{id:"tracking",title:"Tracking only"}];
  if (limit && limit.choice !== "ignore")
    return [{id:"lb",src:"lb",gentle:true,caution:true,title:"Optional Shorter Routine"}];
  const sets = (ctx.sets || []).filter(s => !s.date || s.date === date);
  const sessions = (ctx.events || []).filter(e => e.date === date && e.k === "session");
  const logged = recoveryTags(sets);
  const lower = sessions.some(coversAxial);
  const tennis = sessions.some(e => e.src === "recovery" && ["tennis","recovery"].includes(e.ref));
  const upper = sessions.some(e => e.src === "recovery" && ["bench","upper"].includes(e.ref));
  const cards = [];
  if (!lower && logged.has("lower")) cards.push(quickCard("squat",{...ctx,date,sets}));
  if (!upper && logged.has("upper")) cards.push(quickCard("bench",ctx));
  if (ctx.sportPacks?.racket === true && logged.has("racket") && !tennis) cards.push(racketCard());
  cards.push(dailyCard(ctx));
  if (new Date(date).getUTCDay() % 6) cards.push(quickCard("posture",ctx));
  if (ctx.sportPacks?.ski === true) cards.push(skiCard({...ctx,date}));
  if (cards.length < 3) cards.push(quickCard("morning",ctx));
  return cards.slice(0,3);
}

export function activeRecords(events, sets) {
  const removed = new Set(), parent = new Map(), edits = new Map(), winners = new Map();
  for (const e of events) if (e.k==="delete") {
    removed.add(e.ref);
    const id = e.meta?.replacementId;
    if (id) { parent.set(id,e.ref); edits.set(id,e.ts); }
  }
  for (const s of sets) {
    const original = s.replaces || s.replacementId;
    if (!original) continue;
    parent.set(s.id,original);
    removed.add(original);
  }
  // Compare edit times, not the original workout time retained for display order.
  for (const s of sets) if (parent.has(s.id) && !removed.has(s.id)) {
    let root = parent.get(s.id);
    const seen = new Set();
    while (parent.has(root) && !seen.has(root)) { seen.add(root); root = parent.get(root); }
    const stamp = edits.get(s.id) ?? s.ts;
    const time = typeof stamp==="number" ? stamp : /(?:Z|[+-]\d\d:?\d\d)$/i.test(stamp) ? Date.parse(stamp) || 0 : 0;
    const prior = winners.get(root);
    if (!prior || time>prior.time || time===prior.time && s.id>prior.id) {
      if (prior) removed.add(prior.id);
      winners.set(root,{time,id:s.id});
    } else removed.add(s.id);
  }
  return {
    events:events.filter(e => e.k !== "delete" && !removed.has(e.id) && !(e.k === "set" && removed.has(e.ref))),
    sets:sets.filter(s => !removed.has(s.id))
  };
}

export function dayLevel(a = {}) {
  const count = (a.moves || 0) + (a.sets || 0) + (a.habits || 0) + (a.assessments || 0) + 3 * (a.sessions || 0);
  return {level:count >= 8 ? 4 : count >= 4 ? 3 : count >= 2 ? 2 : count ? 1 : 0,
    recoveryDebt:!!a.axial && !a.recovery};
}

function activityDate(date, ceiling = offsetDay(localDay(),365)) {
  return typeof date==="string" && /^\d{4}-\d\d-\d\d$/.test(date) && date>="1970-01-01" && date<=ceiling &&
    Number.isFinite(Date.parse(date)) && offsetDay(date,0)===date;
}

export function aggregateDays(events = [], sets = [], filter = "All") {
  const days = Object.create(null), ceiling = offsetDay(localDay(),365);
  const get = date => days[date] ||= {moves:0,sessions:0,sets:0,habits:0,assessments:0,volume:0,axial:false,recovery:false};
  const live = activeRecords(events,sets);
  // Imported set log events and dated v2 marks do not establish native v3 use.
  let debtFrom = offsetDay(localDay(),-13);
  for (const r of [...live.events,...live.sets]) {
    if (activityDate(r.date,ceiling) && r.date < debtFrom && !/^(v2:|(?:log:)?(?:fit|csv):)/.test(r.id)) debtFrom = r.date;
  }
  const categories = {lb:"Back",mobility:"Back",custom:"Back",posture:"Desk",ski:"Ski",lift:"Lift",recovery:"Back"};
  for (const e of live.events) {
    if (!activityDate(e.date,ceiling) || e.k === "set") continue;
    const day = get(e.date);
    if (coversAxial(e)) day.recovery = true;
    if (e.k==="session") {
      if (e.src==="lb" || e.src==="mobility" || e.src==="custom" || day.recovery) day.mobility = true;
      if (e.src==="posture") day.desk = true;
      if (e.src==="ski") day.ski = (day.ski || 0)+1;
    }
    const category = e.k === "habit" ? "Habits" : e.ref === "bench" ? "Desk" : categories[e.src];
    if (filter !== "All" && filter !== category) continue;
    const key = {move:"moves",session:"sessions",habit:"habits",assess:"assessments"}[e.k];
    if (key) day[key]++;
  }
  const inferred = new Map();
  for (const s of live.sets) {
    if (!activityDate(s.date,ceiling)) continue;
    const day = get(s.date);
    if (!isWarmup(s)) {
      if (!inferred.has(s.exercise)) inferred.set(s.exercise,liftTags(s.exercise));
      const has = t=>s.tags?.includes(t) || inferred.get(s.exercise).includes(t);
      day.axial ||= has("axial");
      if (s.reps) {
        day.lift = true;
        if (has("squat") || has("hinge")) day.axialKg = (day.axialKg || 0)+(s.weightKg || 0)*s.reps;
      }
    }
    if (!s.reps && (s.seconds || s.distance)) {
      day.cardio = true;
      if (/tennis/i.test(s.exercise) && s.seconds) day.tennis = (day.tennis || 0)+s.seconds/60;
    }
    if (filter !== "All" && filter !== "Lift") continue;
    day.sets++;
    if (!isWarmup(s)) day.volume += (s.weightKg || 0) * (s.reps || 0);
  }
  for (const [date,day] of Object.entries(days)) {
    Object.assign(day,dayLevel(day));
    day.eligible = day.axial && date >= debtFrom;
    if (!day.eligible || !["All","Lift"].includes(filter)) day.recoveryDebt = false;
  }
  return days;
}
// Count calendar days through the selected date, including one isolated miss.
export function computeRunStats(dayMap, through, since) {
  const ceiling = offsetDay(localDay(),365);
  const dates = Object.keys(dayMap).filter(d => activityDate(d,ceiling) && (!through || d<=through) && (!since || d>=since)).sort();
  let activeDays = 0, misses = 0, run = 0, last;
  function gapBefore(date) {
    if (!last) return;
    const gap = (Date.parse(date)-Date.parse(last))/86400000-1;
    misses += gap;
    run = gap > 1 ? 0 : run+gap;
  }
  for (const date of dates) {
    const day = dayMap[date];
    if (!(typeof day==="number" ? day : day?.level ?? dayLevel(day).level)) continue;
    gapBefore(date);
    last = date;
    activeDays++;
    run++;
  }
  const end = activityDate(through,ceiling) ? through : dates.at(-1);
  if (end && last) gapBefore(offsetDay(end,1));
  return {run,misses,activeDays};
}

export function progressWindow(days,today) {
  const monday = offsetDay(today,-((new Date(today).getUTCDay()+6)%7));
  const start = offsetDay(monday,-52*7);
  return {monday,start,...computeRunStats(days,today,start)};
}

export function welcomeStats(events,sets,today = localDay()) {
  const days = aggregateDays(events,sets);
  const {monday,run:calendarRun} = progressWindow(days,today);
  // The calendar run includes a single missed day. Today is still in progress.
  const run = days[today]?.level ? calendarRun : Math.max(0,calendarRun-1);
  const strip = Array.from({length:7},(_,i)=>{
    const date = offsetDay(today,i-6);
    return {date,active:!!days[date]?.level};
  });
  const monthStart = today.slice(0,8)+"01";
  let month = 0;
  const weeks = new Set();
  for (const [date,day] of Object.entries(days)) {
    if (!day.level || date>today) continue;
    if (date>=monthStart) month++;
    weeks.add(Math.floor((Date.parse(date)-Date.parse(monday))/604800000));
  }
  // An unfinished week can still extend a run of active Monday–Sunday weeks.
  let weekly = Number(weeks.has(0));
  for (let i=-1; weeks.has(i); i--) weekly++;
  return {strip,active:strip.filter(d=>d.active).length,run,weekly,month};
}

export function brzycki1RM(weightKg, reps, warmup = false) {
  if (warmup || !(weightKg > 0) || !Number.isInteger(reps) || reps < 1 || reps > 12) return null;
  return reps === 1 ? weightKg : Math.round(2 * weightKg / (1.0278 - .0278 * reps)) / 2;
}

export function updateBest(bests, set) {
  if (isWarmup(set) || !set.reps) return [];
  const {exercise,weightKg:w = 0,reps:r} = set;
  const prior = bests[exercise];
  const best = bests[exercise] ||= {maxKg:0,maxE1rm:null,repsByWeight:{}};
  const beaten = prior && !Object.entries(best.repsByWeight).some(([kg,reps]) => +kg >= (w || 0) && reps >= r);
  best.maxKg = Math.max(best.maxKg,w || 0);
  const estimate = brzycki1RM(w,r);
  if (estimate && estimate > best.maxE1rm) best.maxE1rm = estimate;
  best.repsByWeight[w || 0] = Math.max(best.repsByWeight[w || 0] || 0,r);
  return beaten ? [r+"RM"] : [];
}

export function setOrder(a,b) {
  const cmp = (x,y) => x < y ? -1 : x > y ? 1 : 0;
  const key = s => s.order ?? s.ts ?? "";
  const x = key(a), y = key(b);
  return cmp(a.date,b.date) || cmp(typeof x,typeof y) || cmp(x,y) || cmp(a.id,b.id);
}

export function computeBests(sets, trophies = new Map()) {
  const bests = Object.create(null);
  for (const s of [...sets].sort(setOrder)) {
    const [pr] = updateBest(bests,s);
    if (pr) trophies.set(s.id,pr);
  }
  return bests;
}

export function bodyHistory(events,ref = "bodyweight") {
  const rows = activeRecords(events,[]).events.filter(e => e.k === "metric" && e.src === "body" && e.ref === ref &&
    e.meta && typeof e.meta === "object" && !Array.isArray(e.meta) && Number.isFinite(e.meta.value))
    .sort((a,b) => Date.parse(a.ts)-Date.parse(b.ts));
  return rows.map((e,i) => ({...e,delta:i ? +(e.meta.value-rows[i-1].meta.value).toFixed(2) : null})).reverse();
}
