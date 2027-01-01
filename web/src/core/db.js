import { effects } from "./context.js";
import { consumeOccurrence, occurrences } from "./csv.js";
import { t } from "./i18n.js";
import {
  latestCheckIn, localState, migrateV2, safetyAcknowledgment, storedAssessment, uid,
  validSafetyAck
} from "./model.js";
import { activeRecords, checkInLimit, flexionSensitive } from "./rules.js";

function offlinePlateEdits(saved) {
  // Legacy fallback snapshots expanded untouched denominations to 99.
  // A recorded reset (null) or explicit edit to 99 still takes precedence.
  if (saved.plateEdits!==undefined) return saved.plateEdits;
  return Object.fromEntries(Object.entries(saved.plateInventory || {}).filter(([,pairs])=>pairs!==99));
}
const routineKey = r => r?.id || String(r?.name || "").trim().toLowerCase();
const customKey = x => String(typeof x === "string" ? x : x?.exercise || "").toLowerCase();
const routineName = row => String(row?.name || "").trim().toLowerCase();
function libraryRows(key,rows) {
  return new Map((rows || []).map(row => [key==="custom" ? customKey(row) :
    row.id || "name:"+routineName(row),row]));
}
function recoverLibrary(next,fallback,keys) {
  const legacy = !fallback.fallbackEdits || fallback.fallbackEdits.legacy;
  for (const key of keys) {
    const edits = new Set(fallback.fallbackEdits?.[key]);
    if (!edits.size && !(legacy && fallback[key]?.length)) continue;
    const saved = libraryRows(key,next[key]), offline = libraryRows(key,fallback[key]);
    for (const id of edits) {
      if (!offline.has(id)) saved.delete(id);
      else if (saved.has(id)) saved.set(id,offline.get(id));
    }
    const names = key==="routines" ? new Map([...saved].map(([id,row])=>[routineName(row),id])) : null;
    for (const [id,row] of offline) {
      if (saved.has(id) || !legacy && !edits.has(id)) continue;
      const match = names?.get(routineName(row));
      if (match !== undefined) {
        if (edits.has(id)) saved.set(match,{...row,id:saved.get(match).id ?? row.id});
      } else {
        saved.set(id,row);
        names?.set(routineName(row),id);
      }
    }
    next[key] = [...saved.values()];
  }
}

export async function openDatabase() {
  const fallbackKey = "goodstretch_v4_fallback";
  const genKey = fallbackKey+"_gen";
  const safetyKey = "goodstretch_safety_v1";
  const legacySafetyKey = "goodstretch.safety.v1";
  const flagged = a => a?.redFlags === true || a?.redFlags?.length;
  const newerAck = (saved,other) => validSafetyAck(other?.safetyAck) &&
    (!validSafetyAck(saved?.safetyAck) || other.safetyAck.ts > saved.safetyAck.ts);
  const newestAck = (...sources) => sources.reduce((best,s) => newerAck(best,s) ? s : best,undefined)?.safetyAck;
  const pendingFlexion = s => s?.sensitivity==="flexion" && s.sensitivityEdited!==false;
  const sameReport = (a,b) => a && b && a.id===b.id && a.ts===b.ts && a.date===b.date;
  function withMarker(a,b) {
    const win = latestCheckIn(a,b), other = win === a ? b : a;
    // Either copy may come from a legacy marker that omitted the trigger.
    return sameReport(win,other) && !win.trigger && other.trigger ? {...win,trigger:other.trigger} : win;
  }
  const safety = a => a ? {id:a.id,date:a.date,ts:a.ts,scale:a.scale,trigger:a.trigger,redFlags:a.redFlags || [],backPain:a.backPain ?? a.pain,priorBackPain:a.priorBackPain,morningStiffness:a.morningStiffness ?? a.stiffness} : null;
  // Retain the original compact marker shape. The ID is needed to distinguish
  // reports with identical timestamps and symptoms, even without IndexedDB.
  function marker() {
    let m;
    try {
      m = JSON.parse(localStorage.getItem(safetyKey) || localStorage.getItem(legacySafetyKey));
    } catch {
      return {initialized:false,corrupt:true};
    }
    if (m!=null && (typeof m!=="object" || Array.isArray(m) ||
        m.latestSafety!=null && (typeof m.latestSafety!=="object" || Array.isArray(m.latestSafety))))
      return {initialized:false,corrupt:true};
    if (m?.latestSafety && m.latestSafetyId != null) m.latestSafety.id = m.latestSafetyId;
    return m;
  }
  function reconcile(s,external) {
    if (!s || !external) return s;
    const current = storedAssessment(s);
    if (latestCheckIn(current,external) === external &&
        (!sameReport(current,external) || JSON.stringify(current.redFlags) !== JSON.stringify(external.redFlags))) {
      s.safetyReport = external;
    }
    return s;
  }
  function rememberSafety(s,delta,replace) {
    let latestSafety;
    try {
      const rows = db && delta || s;
      const flexion = pendingFlexion(s), sensitivityChanged = delta?.prefs?.sensitivity!==undefined;
      if (!flexion && !sensitivityChanged && !validSafetyAck(s?.safetyAck) && delta?.prefs?.safetyAck===undefined &&
          !rows?.events?.length && !rows?.sets?.length && !rows?.prefs?.safetyReport && !s?.assessments?.length &&
          !s?.safetyReport && !s?.restoreId && !Object.keys(s?.completedDays || {}).length) return;
      const previous = marker();
      if (previous?.corrupt && !delta?.events?.some(e=>e.k==="assess")) return;
      const local = storedAssessment(s,rows.events || []);
      // A read or unrelated preference save must not reverse a tied report.
      const changed = delta?.events?.some(e => e.k === "assess") || delta?.prefs?.safetyReport;
      const a = changed ? withMarker(previous?.latestSafety,local) : withMarker(local,previous?.latestSafety);
      latestSafety = safety(a);
      if (latestSafety) delete latestSafety.id;
      const primary = db ? s : previous;
      localStorage.setItem(safetyKey,JSON.stringify({initialized:true,latestSafety,latestSafetyId:a?.id,
        safetyAck:replace ? (validSafetyAck(s?.safetyAck) ? s.safetyAck : undefined) : newestAck(s,previous),
        flexion:flexion || (!db && delta && !sensitivityChanged ? previous?.flexion : undefined),
        restoreId:primary?.restoreId,restoreGen:primary?.restoreGen,replacedAt:primary?.replacedAt}));
    } catch {
      // Neither marker may keep granting clearance after a failed publication.
      // Cleanup and the smaller retry must not reject an already committed write.
      for (const key of [safetyKey,legacySafetyKey]) {
        try { localStorage.removeItem(key); } catch {}
      }
      if (flagged(latestSafety)) {
        try { localStorage.setItem(safetyKey,JSON.stringify({initialized:true,latestSafety})); } catch {}
      }
      if (db)
        effects.showStorageWarning(t("Safety metadata unavailable · Free browser storage"));
    }
  }
  function fallbackState(fallback,writing) {
    const m = marker();
    const s = localState(fallback) || migrateV2();
    // A primary preference affects offline playback, not the offline edits recovered later.
    if (!writing && m?.flexion) s.sensitivity = "flexion";
    if (!writing && newerAck(s,m)) s.safetyAck = m.safetyAck;
    if (!fallback) {
      s.restoreGen = generation();
      if (m?.restoreId && m.restoreGen === s.restoreGen) {
        s.restoreId = m.restoreId;
        s.replacedAt = m.replacedAt;
      }
    }
    if (!m?.initialized || !fallback && !flagged(m.latestSafety)) s.storageSafetyHold = true;
    return reconcile(s,m?.latestSafety);
  }
  let lockStalled = false;
  const locked = run => {
    if (lockStalled || !navigator.locks?.request) return run();
    return new Promise((resolve,reject) => {
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        lockStalled = true;
        Promise.resolve().then(run).then(resolve,reject);
      }, 2500);
      navigator.locks.request("goodstretch_db", () => {
        if (timedOut) return;
        clearTimeout(timer);
        return run();
      }).then(value => { if (!timedOut) resolve(value); },
        err => { if (!timedOut) { clearTimeout(timer); reject(err); } });
    });
  };
  const generation = () => +localStorage.getItem(genKey) || 0;
  function remember(gen) {
    try { if (gen && gen>generation()) localStorage.setItem(genKey,gen); } catch {}
  }
  const stores = ["events","sets","kv"];
  let db;
  function degraded() {
    db = null;
    effects.showStorageWarning(t("Degraded storage · Using limited local storage until IndexedDB recovers."));
  }
  try {
    const request = indexedDB.open("goodstretch_v4",3);
    request.onupgradeneeded = () => {
      for (const name of stores) {
        if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name,{keyPath:"id"});
      }
      const kv = request.transaction.objectStore("kv");
      if (request.result.objectStoreNames.contains("outbox")) request.result.deleteObjectStore("outbox");
      const legacy = kv.get("state");
      legacy.onsuccess = () => {
        if (legacy.result?.value) kv.put({id:"state",value:localState(legacy.result.value)});
      };
    };
    db = await new Promise((resolve,reject) => {
      let settled = false;
      const closeLate = () => { try { request.result?.close?.(); } catch {} };
      const settle = fn => value => {
        if (settled) return false;
        settled = true;
        clearTimeout(timer);
        fn(value);
        return true;
      };
      const timer = setTimeout(() => {
        request.onsuccess = closeLate;
        settle(reject)(Error(t("Database open timed out")));
      }, 4000);
      request.onsuccess = () => {
        if (!settle(resolve)(request.result)) closeLate();
      };
      request.onblocked = () => {
        request.onsuccess = closeLate;
        settle(reject)(Error(t("Database blocked")));
      };
      request.onerror = () => settle(reject)(request.error);
    });
    db.onversionchange = () => db.close();
    navigator.storage?.persist?.().catch(() => {});
  } catch { degraded(); }
  function finished(tx, onTimeout) {
    return new Promise((resolve,reject) => {
      let settled = false, timedOut = false;
      const settle = fn => value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(value);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        if (typeof tx.abort === "function") {
          timedOut = true;
          try { tx.abort(); }
          catch {
            timedOut = false;
            return;
          }
        }
        onTimeout?.();
        settle(reject)(Error(t("Storage transaction timed out")));
      }, 4000);
      tx.oncomplete = () => settle(resolve)();
      tx.onabort = () => settle(reject)(timedOut ? Error(t("Storage transaction timed out")) : (tx.error || Error(t("Storage transaction aborted"))));
      tx.onerror = () => settle(reject)(timedOut ? Error(t("Storage transaction timed out")) : (tx.error || Error(t("Storage transaction aborted"))));
    });
  }
  function read() { return locked(readLocked); }
  async function readLocked() {
    let raw, fallback;
    try {
      raw = localStorage.getItem(fallbackKey);
      fallback = localState(JSON.parse(raw));
    }
    catch (error) {
      if (!db) throw error;
      effects.showStorageWarning(t("Could not read fallback history"));
    }
    if (!db) return fallbackState(fallback);
    let requests;
    try {
      const tx = db.transaction(stores);
      requests = stores.map(key => tx.objectStore(key).getAll());
      await finished(tx);
    } catch {
      db.close?.();
      degraded();
      return fallbackState(fallback);
    }
    const [events,sets,kv] = requests.map(r => r.result);
    const saved = kv.find(k => k.id === "state")?.value;
    const m = marker();
    const current = saved && reconcile({...localState(saved),events,sets},m?.latestSafety);
    if (m?.corrupt && current) current.storageSafetyHold = true;
    let gen = saved?.restoreGen ?? generation();
    remember(gen);
    rememberSafety(current);
    if (!fallback || fallback.fallbackDirty === false) {
      if (!current && (m?.corrupt || m?.initialized || flagged(m?.latestSafety))) return fallbackState();
      return current;
    }

    // Keep primary preferences except for the explicit merges below.
    let merged = current || (m?.restoreId && fallback.replacedGen ? fallbackState() :
      reconcile({...fallback,events:[],sets:[]},m?.latestSafety));
    delete merged.fallbackDirty;
    // Older fallback snapshots have no dirty marker. Treat them as pending too.
    async function mergeHistory(safetyOnly) {
      const applyMerge = base => {
        const next = {...base};
        delete next.fallbackDirty;
        const baseGen = base.restoreGen ?? gen;
        next.restoreGen = safetyOnly ? baseGen : Math.max(baseGen,fallback.restoreGen || 0);
        const prefs = {restoreGen:next.restoreGen};
        const assessment = safetyOnly ? safety(storedAssessment(fallback)) : fallback.safetyReport;
        if (assessment || next.safetyReport) {
          next.safetyReport = withMarker(next.safetyReport || safety(storedAssessment(next)),assessment);
          prefs.safetyReport = next.safetyReport;
        }
        if (newerAck(next,fallback) && (!safetyOnly || fallback.safetyAck.mode==="tracking_only"))
          prefs.safetyAck = next.safetyAck = fallback.safetyAck;
        if (!safetyOnly && fallback.lastWelcomeDate > (next.lastWelcomeDate || ""))
          prefs.lastWelcomeDate = next.lastWelcomeDate = fallback.lastWelcomeDate;
        if (!safetyOnly && fallback.limitDecision?.decidedAt > (next.limitDecision?.decidedAt || 0))
          prefs.limitDecision = next.limitDecision = fallback.limitDecision;
        let sets = [], events = [];
        if (!safetyOnly) {
          if (pendingFlexion(fallback)) prefs.sensitivity=next.sensitivity=fallback.sensitivity;
          const routines=new Map([...(next.stretchRoutines || []),...(fallback.stretchRoutines || [])].map(r=>[r.id,r]));
          prefs.stretchRoutines=next.stretchRoutines=[...routines.values()];
          prefs.exerciseNotes=next.exerciseNotes={...next.exerciseNotes,...fallback.exerciseNotes};
          if (fallback.plateInventory || fallback.plateEdits===null) {
            const edits=offlinePlateEdits(fallback);
            const inventory=edits && next.plateInventory
              ? {...next.plateInventory,...edits} : fallback.plateInventory;
            prefs.plateInventory=next.plateInventory=inventory;
          }
          if (fallback.fallbackEdits && fallback.customEdits === undefined) {
            recoverLibrary(next,fallback,["custom"]);
            prefs.custom = next.custom;
          } else {
            const offlineCustomKeys = fallback.customEdits !== undefined
              ? new Set(fallback.customEdits.map(customKey)) : null;
            const offlineCustom = offlineCustomKeys !== null
              ? (fallback.custom || []).filter(ex => offlineCustomKeys.has(customKey(ex)))
              : (fallback.custom || []);
            if (offlineCustom.length) {
              const custom = new Map((next.custom || []).map(ex => [customKey(ex),ex]));
              for (const ex of offlineCustom) custom.set(customKey(ex),ex);
              prefs.custom = next.custom = [...custom.values()];
            }
          }
          if (fallback.fallbackEdits && fallback.routineEdits === undefined && fallback.routineDeleted === undefined) {
            recoverLibrary(next,fallback,["routines"]);
            prefs.routines = next.routines;
          } else {
            const offlineRoutines = fallback.routineEdits !== undefined
              ? (fallback.routines || []).filter(r => fallback.routineEdits.includes(routineKey(r)))
              : (fallback.routines || []);
            const deletedRoutines = new Set(fallback.routineDeleted || []);
            if (offlineRoutines.length || deletedRoutines.size) {
              const list = (next.routines || []).filter(r => !deletedRoutines.has(routineKey(r)));
              for (const r of offlineRoutines) {
                const byId = r.id ? list.findIndex(x => x.id === r.id) : -1;
                const byName = list.findIndex(x => x.name.trim().toLowerCase() === r.name.trim().toLowerCase());
                const idx = byId >= 0 ? byId : byName;
                if (idx >= 0) list[idx] = {...r,id:list[idx].id ?? r.id};
                else list.push(r);
              }
              prefs.routines = next.routines = list;
            }
          }

          // Shared IDs already match one-to-one. Only independent imports need
          // occurrence matching, since identical manual sets may be intentional.
          const shared=new Set(fallback.sets.map(s=>s.id)), skip=new Set();
          const counts=occurrences(activeRecords(next.events,next.sets).sets.filter(s=>!shared.has(s.id)));
          const have=new Set(next.sets.map(s=>s.id));
          for (const s of activeRecords(fallback.events,fallback.sets).sets)
            if (!have.has(s.id) && (s.importKey || s.id.startsWith("csv:")) && consumeOccurrence(counts,s)) skip.add(s.id);
          sets=fallback.sets.filter(s=>!have.has(s.id) && !skip.has(s.id));
          const logged=new Set(next.events.map(e=>e.id));
          events=fallback.events.filter(e=>!logged.has(e.id) && !(e.k==="set" && skip.has(e.ref)));
          next.sets=next.sets.concat(sets);
          next.events=next.events.concat(events);
        }
        return {next,prefs,sets,events};
      };
      merged = await commitLocked(merged,{},false,gen,{mergingHistory:applyMerge});
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      // A replacement is a complete history. Only deltas belonging to the
      // same replacement may be merged into it after a recovery retry.
      const conflict = fallback.replacedGen
        ? fallback.replacedGen <= gen && (!fallback.restoreId || fallback.restoreId !== merged.restoreId)
        : (fallback.restoreGen ?? 0) < gen || !!merged.restoreId && fallback.restoreId !== merged.restoreId;
      const newer = fallback.replacedGen === gen && conflict &&
        (fallback.replacedAt > (merged.replacedAt || 0) ||
          fallback.replacedAt === merged.replacedAt && fallback.restoreId > merged.restoreId);
      if (fallback.replacedGen > gen || newer) {
        const priorId = merged.restoreId;
        merged = fallback;
        await commitLocked(merged,merged,true,gen,{priorId});
        delete merged.replacedGen;
        delete merged.fallbackDirty;
      } else await mergeHistory(conflict);
      gen = merged.restoreGen;
      remember(gen);
      const latest = localStorage.getItem(fallbackKey);
      if (latest === raw) {
        localStorage.removeItem(fallbackKey);
        delete merged.fallbackEdits;
        delete merged.sensitivityEdited;
        rememberSafety(merged,null,true);
        return merged;
      }
      raw = latest;
      fallback = localState(JSON.parse(raw));
      if (!fallback || fallback.fallbackDirty === false) return merged;
    }
    effects.showStorageWarning(t("Fallback history is still changing · Reload to finish recovery"));
    return merged;
  }
  function commit(state, changes = state, replace = false, expectedRestoreGen = state.restoreGen ?? 0) {
    return locked(() => commitLocked(state,changes,replace,expectedRestoreGen));
  }
  async function commitLocked(state, changes, replace, expectedRestoreGen,{priorId,mergingHistory} = {}) {
    const full = replace || changes === state;
    const {sourceId,training,flagReview} = full ? {} : changes;
    // Recovery copies already committed history. Today's limit applies to new activity.
    const guided = !full && !mergingHistory && (changes.guided || changes.events?.some(e=>["move","session"].includes(e.k)));
    const guarded = training || guided || replace || flagReview !== undefined;
    const conflict = () => Object.assign(Error(t("Set has changed. Reopen the day.")),{name:"SetConflict"});
    const checkInChanged = () => Object.assign(Error(t("Check-in changed")),{name:"SafetyChanged"});
    state.figure = state.figure === "female" ? "female" : "male";
    const {events,sets,fallbackDirty,fallbackEdits,sensitivityEdited,replacedGen,plateEdits,customEdits,routineEdits,routineDeleted,...prefs} = state;
    const mergePrefs = saved => {
      const next = {...(saved || prefs),...changes.prefs};
      if (changes.prefs?.safetyReport && saved?.safetyReport)
        next.safetyReport = withMarker(saved.safetyReport,next.safetyReport);
      return localState(next);
    };
    function check(saved,history,original,storedSets) {
      const gen = saved?.restoreGen ?? generation();
      if ((!replace || replacedGen) && (gen !== expectedRestoreGen ||
          saved?.restoreId && saved.restoreId !== (replacedGen && replace ? priorId : state.restoreId)))
        throw Object.assign(Error(t("History restored")),{name:"AbortError"});
      const m = guarded && marker();
      const fallback = db && guarded ? JSON.parse(localStorage.getItem(fallbackKey)) : null;
      const pendingFallback = fallback?.fallbackDirty!==false ? fallback : null;
      const ack = guided && newestAck(saved,pendingFallback,m);
      const stored = guarded && withMarker(storedAssessment(saved,history),storedAssessment(fallback));
      const a = guarded && withMarker(stored,m?.latestSafety);
      if (replace) {
        prefs.restoreGen = state.restoreGen = replacedGen || Math.max(gen,expectedRestoreGen)+1;
        prefs.restoreId = state.restoreId = replacedGen && state.restoreId || uid();
        prefs.replacedAt = state.replacedAt = replacedGen && state.replacedAt ||
          Math.max(Date.now(),(saved?.replacedAt || 0)+1,(fallback?.replacedAt || 0)+1);
        if (a && latestCheckIn(storedAssessment(state),a) === a)
          prefs.safetyReport = state.safetyReport = safety(a);
      }
      if (flagReview !== undefined) {
        const active = safetyAcknowledgment(a);
        if (!active || !flagReview || active.ackId !== flagReview.ackId || active.ackTs !== flagReview.ackTs ||
            JSON.stringify(active.ackFlags) !== JSON.stringify(flagReview.ackFlags))
          throw Object.assign(Error(t("Review updated red flags")),{name:"SafetyChanged"});
      }
      const hold = m?.corrupt || saved?.storageSafetyHold || !saved && m?.initialized;
      if (changes.welcomeFrom !== undefined) {
        // A partial report must never overwrite a newer check-in from another tab.
        if (saved?.lastWelcomeDate === changes.prefs.lastWelcomeDate)
          throw Object.assign(Error(t("Already welcomed")),{name:"AbortError"});
        if (hold || a?.id !== changes.welcomeFrom?.id || a?.ts !== changes.welcomeFrom?.ts)
          throw checkInChanged();
      }
      const checkingIn = changes.prefs?.storageSafetyHold === false && !changes.sets?.length &&
        changes.events?.length === 1 && changes.events[0].k === "assess" && changes.events[0].meta?.date;
      // Resolve against durable data inside the transaction. An old tab cannot
      // apply a choice to a newer report or supply its own clearance with a move.
      if (training && changes.prefs?.limitDecision && !checkInLimit(a,changes.prefs.limitDecision)?.choice)
        throw checkInChanged();
      const decision = fallback?.limitDecision?.decidedAt > (saved?.limitDecision?.decidedAt || 0)
        ? fallback.limitDecision : saved?.limitDecision;
      const limit = guided && checkInLimit(a,decision);
      const shorter = changes.guided ? changes.guided === "shorter" :
        changes.events?.every(e=>e.src === "lb" && e.meta?.key?.startsWith("g-"));
      if (guided && (ack?.mode === "tracking_only" ||
          limit && limit.choice !== "ignore" && (limit.kind === "pause" || !shorter)))
        throw Object.assign(Error(t("Guided exercise paused")),{name:"SafetyAlert"});
      if ((training || guided) && (hold && !checkingIn || flagged(a)))
        throw Object.assign(Error(t("Safety alert active")),{name:"SafetyAlert"});
      if (guided) {
        const flexion = pendingFlexion(pendingFallback) || !db && m?.flexion ||
          flexionSensitive({sensitivity:saved?.sensitivity,latestAssessment:a});
        if (flexion && (changes.e03 || changes.prefs?.swipeSession?.moves?.some(m=>m?.id==="E03") ||
            changes.events?.some(e=>e.k==="move" && e.ref==="E03")))
          throw checkInChanged();
      }
      // A second tab may finish the same move while this tab is counting down.
      const move = guided && changes.events?.find(e=>e.k==="move" && e.meta?.key);
      if (move?.meta?.routineId && !saved?.stretchRoutines?.some(r=>r.id===move.meta.routineId))
        throw Object.assign(Error(t("Routine removed")),{name:"AbortError"});
      if (move && activeRecords(history || [],[]).events.some(e=>e.k==="move" && e.date===move.date &&
          e.src===move.src && e.meta?.key===move.meta.key && e.meta.index===move.meta.index && e.ref===move.ref))
        throw Object.assign(Error(t("Move already recorded")),{name:"AbortError"});
      if (sourceId != null && (!original || history.some(e => e.k==="delete" && e.ref===sourceId))) throw conflict();
      if (saved) changes.edit?.(saved);
      changes.checkImport?.(saved || prefs,history,storedSets);
    }
    if (!db) {
      const prior = JSON.parse(localStorage.getItem(fallbackKey));
      if (!prior && full && !replace) state.restoreGen = expectedRestoreGen = Math.max(generation(),expectedRestoreGen);
      const durable = fallbackState(prior,true);
      if (!prior && full && !replace && !state.restoreId) state.restoreId = durable.restoreId;
      check(durable,durable.events,sourceId != null && durable.sets.some(s => s.id === sourceId),durable.sets);
      const saved = !full && durable;
      const next = full ? state : mergePrefs(saved);
      if (saved) {
        next.sensitivityEdited = !!(saved.sensitivityEdited || changes.prefs?.sensitivity!==undefined ||
          prior?.fallbackDirty!==false && saved.sensitivityEdited===undefined && saved.sensitivity==="flexion");
        for (const key of ["events","sets"]) {
          const rows = new Map(saved[key].map(row => [row.id,row]));
          for (const row of changes[key] || []) rows.set(row.id,row);
          next[key] = [...rows.values()];
        }
      }
      // An offline editor starts with standard counts, not the primary gym's
      // inventory. Only an explicit reset (null) replaces the entire map.
      if (!full && changes.prefs?.plateInventory!==undefined)
        next.plateEdits=changes.plate && saved.plateEdits!==null
          ? {...offlinePlateEdits(saved),[changes.plate]:next.plateInventory[changes.plate]} : null;
      if (!full && changes.prefs?.custom!==undefined) {
        const prev = new Map((saved.custom || []).map(x => [customKey(x),JSON.stringify(x)]));
        const edited = (next.custom || []).filter(x => prev.get(customKey(x)) !== JSON.stringify(x)).map(customKey);
        const baseEdits = saved.customEdits !== undefined
          ? saved.customEdits.map(customKey)
          : (saved.fallbackEdits && !saved.fallbackEdits.legacy
            ? (saved.fallbackEdits.custom || []).map(customKey)
            : (prior && saved.fallbackDirty !== false ? (saved.custom || []).map(customKey) : []));
        next.customEdits = [...new Set([...baseEdits,...edited])];
      }
      if (!full && changes.prefs?.routines!==undefined) {
        const prev = new Map((saved.routines || []).map(r => [routineKey(r),JSON.stringify(r)]));
        const nextKeys = new Set((next.routines || []).map(routineKey));
        const edited = (next.routines || []).filter(r => prev.get(routineKey(r)) !== JSON.stringify(r)).map(routineKey);
        const removed = [...prev.keys()].filter(k => !nextKeys.has(k));
        const legacyRoutines = saved.fallbackEdits && !saved.fallbackEdits.legacy
          ? (saved.fallbackEdits.routines || []).map(k => String(k).replace(/^name:/,"")) : null;
        const baseEdits = saved.routineEdits !== undefined
          ? saved.routineEdits
          : (legacyRoutines ? legacyRoutines.filter(k => prev.has(k))
            : (prior && saved.fallbackDirty !== false ? (saved.routines || []).map(routineKey) : []));
        const legacyDeleted = legacyRoutines ? legacyRoutines.filter(k => !prev.has(k)) : [];
        next.routineEdits = [...new Set([...baseEdits,...edited])].filter(k => nextKeys.has(k));
        next.routineDeleted = [...new Set([...[...(saved.routineDeleted || []),...legacyDeleted].filter(k => !nextKeys.has(k)),...removed])];
      }
      if (replace) next.replacedGen = next.restoreGen;
      if (!replace) reconcile(next,storedAssessment(durable));
      localStorage.setItem(fallbackKey,JSON.stringify({...next,fallbackDirty:true}));
      rememberSafety(next,full ? null : changes,replace);
      if (!full) {
        reconcile(state,storedAssessment(next));
        if (next.storageSafetyHold) state.storageSafetyHold = true;
      }
      return;
    }
    const tx = db.transaction(stores,"readwrite");
    // IDB executes these reads in order, under the same lock as the writes below.
    const history = (guarded || sourceId != null || changes.checkImport || mergingHistory) && tx.objectStore("events").getAll();
    const original = sourceId != null && tx.objectStore("sets").get(sourceId);
    const storedSets = (changes.checkImport || mergingHistory) && tx.objectStore("sets").getAll();
    const kv = tx.objectStore("kv"), prior = kv.get("state");
    let failure, aborted = false, mergedResult, mergedPrefs;
    prior.onsuccess = () => {
      if (aborted) return;
      try {
        const saved = prior.result?.value;
        check(saved,history?.result,original?.result,storedSets?.result);
        if (aborted) return;
        if (typeof mergingHistory === "function") {
          const m = marker();
          const latest = saved
            ? reconcile({...localState(saved),events:history.result,sets:storedSets.result},m?.latestSafety)
            : {...state,events:history.result,sets:storedSets.result};
          if (m?.corrupt && saved) latest.storageSafetyHold = true;
          const delta = mergingHistory(latest);
          changes.prefs = delta.prefs;
          changes.sets = delta.sets;
          changes.events = delta.events;
          mergedPrefs = mergePrefs(saved);
          mergedResult = reconcile({...mergedPrefs,events:delta.next.events,sets:delta.next.sets},m?.latestSafety);
          if (latest.storageSafetyHold) mergedResult.storageSafetyHold = true;
        }
        write(saved);
      } catch (error) {
        failure = error;
        aborted = true;
        try { tx.abort(); } catch {}
      }
    };
    function write(saved) {
      for (const name of ["events","sets"]) {
        const store = tx.objectStore(name);
        if (replace) store.clear();
        for (const row of changes[name] || []) store.put(row);
      }
      if (full) kv.put({id:"state",value:prefs});
      else if (!saved || changes.prefs) kv.put({id:"state",value:mergedPrefs || mergePrefs(saved)});
    }
    try { await finished(tx,() => { aborted = true; }); }
    catch (error) { throw failure || error; }
    if (full || changes.events?.length || changes.sets?.length || changes.prefs?.safetyReport ||
        changes.prefs?.sensitivity!==undefined || changes.prefs?.safetyAck!==undefined)
      rememberSafety(full ? state : (mergedPrefs || mergePrefs(prior.result?.value)),full ? null : changes,replace);
    if (replace) remember(state.restoreGen);
    return mergedResult;
  }
  return {read,commit};
}
