import { db, effects, live, replaceState, setLive, state, useDatabase } from "./context.js";
import { openDatabase } from "./db.js";
import { t } from "./i18n.js";
import { latestCheckIn, migrateV2, uid } from "./model.js";
import { activeRecords, localDay, setOrder, updateBest } from "./rules.js";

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
    if (e.k === "assess" && e.meta?.date) history.set(e.meta.id || e.ref,latestCheckIn(history.get(e.meta.id || e.ref),e.meta));
    if (e.k === "session" && e.src === "lb" && e.meta?.day) state.completedDays[e.meta.day] = e.meta.gentle ? "gentle" : "standard";
  }
  live.checkIn = [...history.values()].reduce(latestCheckIn,null);
  state.assessments = [...history.values()].sort((a,b) => String(a.date).localeCompare(String(b.date)) || String(a.ts).localeCompare(String(b.ts)));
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
  if (initial) await save(state);
  else if (state.workout?.length) { state.workout=[]; await savePrefs("liftQueue","drafts","workout"); }
}

export function save(changes = {}, replace = false) {
  return persist(state,changes,replace);
}

export function savePrefs(...keys) {
  return save({prefs:Object.fromEntries(keys.map(key => [key,state[key]]))});
}

export function enqueueWrite(operation) {
  const write = (writeQueue || Promise.resolve()).then(operation);
  // A rejected edit is visible to its caller, but must not stop later writes.
  const tail = writeQueue = write.catch(error => {
    if (["SetConflict","SafetyAlert","SafetyChanged","AbortError"].includes(error?.name)) return;
    effects.showStorageWarning(t("Save failed · Export a backup before leaving"));
    if (error && Object.isExtensible(error)) error.storageFailure = true;
    console.error(error);
  }).finally(() => { if (writeQueue === tail) writeQueue = null; });
  return write;
}

async function commitState(next,changes,replace,expectedRestoreGen) {
  try {
    await db.commit(next,changes,replace,expectedRestoreGen);
  } catch (error) {
    if (["SafetyAlert","SafetyChanged","AbortError"].includes(error.name)) await effects.refreshDurable();
    throw error;
  }
  if (replace || changes.events?.length || changes.sets?.length || changes.prefs?.safetyAck || changes.prefs?.safetyReport || changes.prefs?.sportPacks || changes.prefs?.lang || changes.prefs?.figure)
    effects.notifyTabs();
}

export function persist(next,changes,replace = false) {
  const gen = state.restoreGen;
  return enqueueWrite(() => commitState(next,changes,replace,gen));
}

export function newEvent(k,src,ref,meta = {},date = localDay()) {
  return {id:uid(),ts:new Date().toISOString(),date,k,src,ref,meta};
}

export function record(events,sets = [],prefs,sourceId,training = !!sets.length || events.some(e => ["move","session","set"].includes(e.k)),flagReview) {
  const gen = state.restoreGen;
  return enqueueWrite(async () => {
    if (state.storageSafetyHold && events.some(e=>e.k==="assess" && e.meta?.date))
      prefs = {...prefs,storageSafetyHold:false};
    // Recheck after every earlier write has committed and refreshed the live set list.
    if (sourceId != null && !live.sets.some(s => s.id === sourceId))
      throw Object.assign(Error(t("Set has changed. Reopen the day.")),{name:"SetConflict"});
    const next = {...state,...prefs,events:state.events.concat(events),sets:state.sets.concat(sets)};
    await commitState(next,{events,sets,prefs,sourceId,training,flagReview},false,gen);
    Object.assign(state,prefs,{events:next.events,sets:next.sets});
    refreshRecords();
  });
}

export function logSets(sets,prefs,removed = []) {
  const events = sets.map(s => ({...newEvent("set","lift",s.id,{},s.date),id:"log:"+s.id,ts:s.ts}));
  const replacement = removed.length===1 && sets.length===1 ? {replacementId:sets[0].id} : {};
  return record([...removed.map(s => newEvent("delete","lift",s.id,replacement,s.date)),...events],sets,prefs,
    replacement.replacementId ? removed[0].id : undefined,true);
}

export function replaceSet(old,fields,prefs) {
  if (!old?.id) throw Error("Missing original set.");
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
  return {...state,...live.today,latestAssessment:latestCheckIn(live.checkIn,state.safetyReport)};
}

export { migrateV2, latestCheckIn } from "./model.js";
