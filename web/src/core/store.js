import { db, effects, live, practice, replaceState, setLive, state, useDatabase } from "./context.js";
import { openDatabase } from "./db.js";
import { checkBackupSize, serializeBackup } from "./backup.js";
import { occurrences, signature } from "./csv.js";
import { t } from "./i18n.js";
import { latestCheckIn, migrateV2, uid, withMarker } from "./model.js";
import { activeRecords, normalizeAssessment, localDay, setOrder, updateBest } from "./rules.js";

let writeQueue;
export function refreshRecords() { setLive(buildLive(state)); }
export function buildLive(state) {
  state.restoreGen ??= 0;
  if (!state.liftQueue && state.workout?.length) {
    const day = state.lastDate || localDay();
    state.liftQueue = {[day]:[...state.workout]};
    for (const name of state.workout) {
      const row = state.drafts["ex:"+name]?.find(r => !r.id && (r.weightKg || r.reps || r.seconds));
      if (row) state.drafts[JSON.stringify([day,name,null])] = {weight:row.weightKg || "",unit:"kgs",reps:row.reps || "",
        time:row.seconds || "",distanceUnit:"km",warmup:!!row.warmup};
    }
  }
  state.events.sort((a,b) => String(a.date).localeCompare(String(b.date)) || String(a.ts).localeCompare(String(b.ts)));
  state.sets.sort(setOrder);
  const live = activeRecords(state.events,state.sets);
  live.trophies = new Map();
  live.bests = Object.create(null);
  live.byDate = new Map();
  live.byExercise = new Map();
  function index(map,key,row) {
    const bucket = map.get(key);
    if (bucket) bucket.push(row);
    else map.set(key,[row]);
  }
  // activeRecords preserves setOrder. Build both indexes and PRs in that same order.
  for (const s of live.sets) {
    index(live.byDate,s.date,s);
    index(live.byExercise,s.exercise,s);
    const [pr] = updateBest(live.bests,s);
    if (pr) live.trophies.set(s.id,pr);
  }
  state.completedDays = {...state.legacyCompleted};
  const history = new Map(state.assessments.map(a => [a.id,a]));
  const today = localDay();
  live.today = {
    date:today,
    events:[],
    sets:live.byDate.get(today) || []
  };
  for (const e of live.events) {
    if (e.date === today) live.today.events.push(e);
    if (e.k === "assess" && e.meta?.date) history.set(e.meta.id || e.ref,withMarker(history.get(e.meta.id || e.ref),e.meta));
    if (e.k === "session" && e.src === "lb" && e.meta?.day) state.completedDays[e.meta.day] = e.meta.gentle ? "gentle" : "standard";
  }
  if (state.safetyReport) state.safetyReport = normalizeAssessment(state.safetyReport);
  state.assessments = [...history.values()].map(normalizeAssessment).sort((a,b) => String(a.date).localeCompare(String(b.date)) || String(a.ts).localeCompare(String(b.ts)));
  live.checkIn = state.assessments.reduce(latestCheckIn,null);
  return live;
}

export async function loadStore() {
  useDatabase(await openDatabase());
  replaceState(await db.read());
  const initial = !state;
  if (initial) {
    let old;
    try { old = JSON.parse(localStorage.getItem("goodstretch_v2_state") || localStorage.getItem("lower_back_reset_v1")); } catch {}
    replaceState(migrateV2(old || {},localDay()));
  }
  refreshRecords();
  if (state.swipeSession?.date===localDay()) practice.selection = "swipe";
  if (initial) await save(state);
  else if (state.workout?.length) { state.workout=[]; await savePrefs("liftQueue","drafts","workout"); }
}

export function save(changes = {}, replace = false) {
  return persist(state,changes,replace);
}

export function savePrefs(...keys) {
  return save({prefs:Object.fromEntries(keys.map(key => [key,state[key]]))});
}

// Apply just the edited item against the latest durable preference. Publish only after commit.
export const sharedPrefs = ["stretchRoutines","exerciseNotes","plateInventory","custom","routines"];
export function editPref(key,update,plate,guard) {
  const gen=state.restoreGen;
  return enqueueWrite(async ()=>{
    const prefs={...guard?.prefs};
    const edit=saved=>{ prefs[key]=update(saved[key]); };
    edit(state);
    const changes={...guard,prefs,edit,plate};
    if (["stretchRoutines","routines","custom"].includes(key) &&
        (prefs[key]?.length || 0)>=(state[key]?.length || 0)) {
      // Recheck against the latest preferences and both history stores in
      // the write transaction. Deletion stays available to free space.
      changes.checkImport=(saved,events,sets)=>serializeBackup({...saved,...prefs,events,sets});
      changes.checkImport(state,state.events,state.sets);
    }
    await commitState(state,changes,false,gen);
    Object.assign(state,prefs);
  });
}

export function enqueueWrite(operation) {
  const write = (writeQueue || Promise.resolve()).then(operation);
  // A rejected edit is visible to its caller, but must not stop later writes.
  const tail = writeQueue = write.catch(error => {
    if (["SetConflict","SafetyAlert","SafetyChanged","AbortError","BackupSize"].includes(error?.name)) return;
    effects.showStorageWarning(t("Save failed · Check device storage"));
    if (error && Object.isExtensible(error)) error.storageFailure = true;
    console.error(error);
  }).finally(() => { if (writeQueue === tail) writeQueue = null; });
  return write;
}

async function commitState(next,changes,replace,expectedRestoreGen) {
  let value;
  try {
    value = await db.commit(next,changes,replace,expectedRestoreGen);
  } catch (error) {
    if (["SafetyAlert","SafetyChanged","AbortError"].includes(error.name)) await effects.refreshDurable();
    throw error;
  }
  const p = changes.prefs;
  if (replace || changes.events?.length || changes.sets?.length ||
      p && (sharedPrefs.some(k=>p[k]!==undefined) || p.swipeSession !== undefined || p.limitDecision || p.lastWelcomeDate || p.safetyAck || p.safetyReport ||
        p.sportPacks || p.sensitivity || p.lang || p.figure || p.theme ||
        p.voiceGuidance !== undefined || p.voiceLang !== undefined || p.voiceGender !== undefined || p.zenMusic !== undefined))
    effects.notifyTabs();
  return value;
}

export function persist(next,changes,replace = false) {
  const gen = state.restoreGen;
  return enqueueWrite(() => commitState(next,changes,replace,gen));
}

export function newEvent(k,src,ref,meta = {},date = localDay()) {
  return {id:uid(),ts:new Date().toISOString(),date,k,src,ref,meta};
}

export function record(events,sets = [],prefs,sourceId,training = !!sets.length || events.some(e => ["move","session","set"].includes(e.k)),flagReview,importFrom,completeMove) {
  const gen = state.restoreGen;
  const welcomeFrom = prefs?.lastWelcomeDate && events.length ? context().latestAssessment ?? null : undefined;
  return enqueueWrite(async () => {
    if (events.some(e=>e.k==="assess" && e.meta?.date)) {
      prefs = {...prefs,limitDecision:null,swipeSession:null};
      if (state.storageSafetyHold) prefs.storageSafetyHold = false;
    }
    // Recheck after every earlier write has committed and refreshed the live set list.
    if (sourceId != null && !live.sets.some(s => s.id === sourceId))
      throw Object.assign(Error(t("Set has changed. Reopen the day.")),{name:"SetConflict"});
    const next = {...state,...prefs,events:state.events.concat(events),sets:state.sets.concat(sets)};
    const changes={events,sets,prefs,sourceId,training,flagReview,welcomeFrom,completeMove};
    if (importFrom) {
      const before=occurrences(importFrom), additions=prefs.custom;
      // Refuse a stale preview if another writer changed any incoming set count.
      changes.checkImport=(saved,history,rows)=>{
        const counts=occurrences(activeRecords(history,rows).sets);
        for (const s of sets) {
          const key=signature(s);
          if (counts.get(key)!==before.get(key)) throw Object.assign(Error(t("Import changed")),{name:"AbortError"});
        }
        const known=new Map((saved.custom || []).map(ex=>[ex.exercise,ex]));
        for (const ex of additions) if (!known.has(ex.exercise)) known.set(ex.exercise,ex);
        prefs.custom=[...known.values()];
        next.events=history.concat(events);
        next.sets=rows.concat(sets);
        checkBackupSize(serializeBackup({...saved,...prefs,events:next.events,sets:next.sets}),512*1024);
      };
      changes.checkImport(state,state.events,state.sets);
    }
    await commitState(next,changes,false,gen);
    Object.assign(state,prefs,{events:next.events,sets:next.sets});
    refreshRecords();
  });
}

export function withStiffness(latest,date,score) {
  // Preserve earlier soreness for routing without plotting it as a new measurement.
  const prior = latest?.date===date ? latest : {
    priorBackPain:latest?.backPain ?? latest?.priorBackPain,trigger:latest?.trigger,redFlags:latest?.redFlags
  };
  return {...prior,date,scale:5,morningStiffness:score,redFlags:prior.redFlags || []};
}

export async function saveWelcome(score) {
  const date = localDay(), prefs = {lastWelcomeDate:date};
  if (score == null) {
    await save({prefs});
    Object.assign(state,prefs);
    return;
  }
  if (!Number.isInteger(score) || score<0 || score>5) throw RangeError(t("Invalid stiffness"));
  const a = withStiffness(context().latestAssessment,date,score);
  const existing = live.today.events.findLast(e=>e.k==="assess" && (e.meta?.id || e.ref)===a.id);
  a.id ??= uid();
  a.ts = new Date().toISOString();
  const rows = existing ? [newEvent("delete",existing.src,existing.id)] : [];
  rows.push(newEvent("assess","lb",a.id,a,date));
  await record(rows,[],prefs,null,true);
}

export function logSets(sets,prefs,removed = [],importFrom) {
  const events = sets.map(s => ({...newEvent("set","lift",s.id,{},s.date),id:"log:"+s.id,ts:s.ts}));
  const replacement = removed.length===1 && sets.length===1 ? {replacementId:sets[0].id} : {};
  return record([...removed.map(s => newEvent("delete","lift",s.id,replacement,s.date)),...events],sets,prefs,
    replacement.replacementId ? removed[0].id : undefined,true,undefined,importFrom);
}

export function replaceSet(old,fields,prefs) {
  if (!old?.id) throw Error(t("Missing original set."));
  const set = {...old,...fields,id:uid(),replaces:old.id,date:old.date,exercise:old.exercise,category:old.category,
    order:old.order ?? old.ts,ts:old.ts};
  delete set.pr;
  delete set.replacementId;
  return logSets([set],prefs,[old]);
}

export function undoRecords(rows,prefs) {
  return record(rows.map(row => newEvent("delete",row.src || "lift",row.id)),[],prefs);
}

export function context() {
  return {...state,...live.today,latestAssessment:withMarker(live.checkIn,state.safetyReport)};
}

export { migrateV2, latestCheckIn } from "./model.js";
