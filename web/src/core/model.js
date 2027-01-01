import { DATA } from "./data.js";
import { activeRecords, pauseGuidance, shorterRoutine } from "./rules.js";

export function uid() {
  return globalThis.crypto?.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
}
// Legacy routines have no media preference. Only explicit consent enables it.
export const usesYoutube = routine => routine?.useYoutubeInAuto === true;

export const validRound = r => Number.isInteger(r) && r>0 && r<=99;

// Strip obsolete preferences from earlier local databases.
export function localState(value) {
  if (!value) return value;
  const {agentConfig,adviceList,digest,outbox,cursor,bridgeId,deviceId,...local} = value;
  // A saved trip predates the pack switch. An explicit opt-out always wins.
  if (local.sportPacks === undefined) local.sportPacks = {ski:!!local.skiDate,racket:false};
  local.figure = local.figure === "female" ? "female" : "male";
  if (typeof local.voiceGuidance !== "boolean") local.voiceGuidance = true;
  if (typeof local.zenMusic !== "boolean") local.zenMusic = true;
  if (!["auto","en","yue"].includes(local.voiceLang)) local.voiceLang = "auto";
  if (!["female","male"].includes(local.voiceGender)) local.voiceGender = "female";
  if (!["auto","light","dark"].includes(local.theme)) local.theme = "auto";
  const swipe = local.swipeSession;
  if (swipe!=null) {
    if (typeof swipe.date!=="string" || typeof swipe.baseKey!=="string" ||
        !Array.isArray(swipe.moves) || !swipe.moves.length ||
        !swipe.moves.every(m=>typeof m?.id==="string" && Object.hasOwn(DATA.exercises,m.id)))
      local.swipeSession = null;
    else if (!validRound(swipe.round)) local.swipeSession = {...swipe,round:0};
  }
  local.stretchRoutines ??= [];
  local.exerciseNotes ??= {};
  local.plateInventory ??= null;
  return local;
}

export function validSafetyAck(ack) {
  return ack?.version === 1 && ["full","tracking_only"].includes(ack.mode) &&
    Number.isSafeInteger(ack.ts) && ack.ts > 0;
}

export function migrateV2(old = {}, date = new Date().toLocaleDateString("sv-SE")) {
  // v2 program-day numbers have no calendar dates. Keep their path marks without inventing activity.
  const state = {
    currentDay:1,figure:"male",theme:"auto",lang:"en",sensitivity:"standard",gentleMode:false,voiceGuidance:true,voiceLang:"auto",voiceGender:"female",completedDays:{},checkedHabits:{},
    postureChecked:{},assessments:[],skiPhase:"phase1",...localState(old),
    events:[],sets:[],safetyAck:null,restoreGen:0,custom:[],drafts:{},workout:[],positions:{}
  };
  function add(k,src,day,ref,meta = {}) {
    if (!/^\d{4}-\d\d-\d\d$/.test(day)) return;
    const id = `v2:${k}:${src}:${day}:${ref}`;
    if (state.events.some(e => e.id === id)) return;
    state.events.push({id,k,src,date:day,ts:meta.ts || day+"T00:00:00",ref,meta});
  }
  for (const a of state.assessments) add("assess","lb",a.date,a.id || uid(),a);
  for (const [day,ids] of Object.entries({...old.habits,...old.checkedHabits}))
    if (Array.isArray(ids)) for (const id of ids) add("habit","lb",day,id);
  for (const [day,ids] of Object.entries(state.postureChecked)) {
    if (!Array.isArray(ids)) continue;
    ids.forEach((id,i) => add("move","posture",day,id,{key:"posture",index:i}));
    if (ids.length >= 4) add("session","posture",day,"posture");
  }
  for (const [key,value] of Object.entries(state.completedDays)) {
    if (value) add("session","lb",value.date || key,"lb",{day:Number(key) || undefined});
  }
  state.lastDate = date;
  state.legacyCompleted = {...state.completedDays};
  return state;
}

export function safetyAcknowledgment(a) {
  const flags = a?.redFlags;
  if (flags !== true && !flags?.length) return null;
  return {ackId:a.id ?? null,ackTs:a.ts ?? a.date,ackFlags:flags === true ? true : [...flags].sort()};
}

export function latestCheckIn(local,remote) {
  if (!local || !remote) return local || remote;
  const time = a => typeof a.ts === "number" ? a.ts :
    /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:?\d\d)$/i.test(a.ts) ? Date.parse(a.ts) : NaN;
  let delta = time(remote) - time(local);
  // A date-only check-in has no known order relative to another on the same day.
  if (!Number.isFinite(delta)) {
    const day = a => Date.parse(a.date || a.ts?.toString().slice(0,10));
    delta = day(remote) - day(local);
  }
  if (delta > 0) return remote;
  if (delta < 0) return local;
  // Tied or unknown times cannot establish that a flag was cleared.
  const severity = a => a.redFlags === true || a.redFlags?.length ? 3 :
    pauseGuidance(a) ? 2 : shorterRoutine(a) ? 1 : 0;
  return severity(remote) >= severity(local) && severity(remote) ? remote : local;
}

export const sameReport = (a,b) => a && b && a.id===b.id && a.ts===b.ts && a.date===b.date;
export function withMarker(a,b) {
  const win = latestCheckIn(a,b), other = win === a ? b : a;
  // Either copy may come from a legacy marker that omitted the trigger.
  return sameReport(win,other) && !win.trigger && other.trigger ? {...win,trigger:other.trigger} : win;
}

export function storedAssessment(s,events=s?.events || []) {
  let a = (s?.assessments || []).reduce(withMarker,s?.safetyReport);
  for (const e of activeRecords(events,[]).events) if (e.k==="assess") a=withMarker(a,e.meta);
  return a;
}
