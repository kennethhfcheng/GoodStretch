import { effects } from "./context.js";
import { t } from "./i18n.js";
import {
  latestCheckIn, localState, migrateV2, safetyAcknowledgment, storedAssessment, uid,
  validSafetyAck
} from "./model.js";
import { activeRecords, checkInLimit } from "./rules.js";

// A degraded store may start with an empty library. Track explicit changes
// so an absent row alone never implies a deletion.
const libraryKeys = ["custom","routines"];
const routineName = row => row.name.trim().toLowerCase();
function libraryRows(key,rows) {
  return new Map((rows || []).map(row => [key==="custom" ? row.exercise.toLowerCase() :
    row.id || "name:"+routineName(row),row]));
}
function trackLibraryEdits(saved,next,changes) {
  for (const key of libraryKeys) {
    if (!Object.hasOwn(changes.prefs || {},key) && changes.editPref?.key !== key) continue;
    const before = libraryRows(key,saved[key]), after = libraryRows(key,next[key]);
    const edits = new Set(saved.fallbackEdits?.[key]);
    for (const id of new Set([...before.keys(),...after.keys()])) {
      if (JSON.stringify(before.get(id)) !== JSON.stringify(after.get(id))) edits.add(id);
    }
    // An upgrade can still be offline when the user makes the first new edit.
    if (saved.fallbackDirty && !saved.fallbackEdits) next.fallbackEdits ??= {legacy:true};
    next.fallbackEdits = {...next.fallbackEdits,[key]:[...edits]};
  }
}
function recoverLibrary(next,fallback) {
  const legacy = !fallback.fallbackEdits || fallback.fallbackEdits.legacy;
  for (const key of libraryKeys) {
    const edits = new Set(fallback.fallbackEdits?.[key]);
    if (!edits.size && !(legacy && fallback[key]?.length)) continue;
    const saved = libraryRows(key,next[key]), offline = libraryRows(key,fallback[key]);
    for (const id of edits) {
      if (!offline.has(id)) saved.delete(id);
      else if (saved.has(id)) saved.set(id,offline.get(id));
    }
    // An unseeded tab can give an existing routine a new ID. For legacy
    // rows without an explicit edit, keep the primary version on any match.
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
  const safety = a => a ? {id:a.id,date:a.date,ts:a.ts,scale:a.scale,redFlags:a.redFlags || [],backPain:a.backPain ?? a.pain,priorBackPain:a.priorBackPain,morningStiffness:a.morningStiffness ?? a.stiffness} : null;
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
        (!current || current.id !== external.id || current.ts !== external.ts || current.date !== external.date ||
         JSON.stringify(current.redFlags) !== JSON.stringify(external.redFlags))) {
      s.safetyReport = external;
    }
    return s;
  }
  function rememberSafety(s,delta) {
    let latestSafety;
    try {
      const rows = db && delta || s;
      if (!rows?.events?.length && !rows?.sets?.length && !rows?.prefs?.safetyReport && !s?.assessments?.length &&
          !s?.safetyReport && !s?.restoreId && !Object.keys(s?.completedDays || {}).length) return;
      const previous = marker();
      if (previous?.corrupt && !delta?.events?.some(e=>e.k==="assess")) return;
      const local = storedAssessment(s,rows.events || []);
      // A read or unrelated preference save must not reverse a tied report.
      const changed = delta?.events?.some(e => e.k === "assess") || delta?.prefs?.safetyReport;
      const a = changed ? latestCheckIn(previous?.latestSafety,local) : latestCheckIn(local,previous?.latestSafety);
      latestSafety = safety(a);
      if (latestSafety) delete latestSafety.id;
      const primary = db ? s : previous;
      localStorage.setItem(safetyKey,JSON.stringify({initialized:true,latestSafety,latestSafetyId:a?.id,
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
  function fallbackState(fallback) {
    const m = marker();
    const s = localState(fallback) || migrateV2();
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
      const fail = error => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      };
      const timer = setTimeout(() => fail(Error("Database open timed out")), 4000);
      request.onsuccess = () => {
        if (settled) return request.result.close();
        settled = true;
        clearTimeout(timer);
        resolve(request.result);
      };
      request.onblocked = () => fail(Error("Database blocked"));
      request.onerror = () => fail(request.error);
    });
    db.onversionchange = () => db.close();
    navigator.storage?.persist?.().catch(() => {});
  } catch { degraded(); }
  function finished(tx,onTimeout) {
    return new Promise((resolve,reject) => {
      let timeout;
      const timer = setTimeout(() => {
        timeout = Error("Storage transaction timed out");
        try { tx.abort(); }
        catch {
          // A write may already be committing. Only its terminal event can
          // tell the caller whether retrying would duplicate a saved edit.
          if (onTimeout) { timeout = null; return; }
        }
        onTimeout?.();
        reject(timeout);
      }, 4000);
      const settle = fn => value => { clearTimeout(timer); fn(value); };
      tx.oncomplete = () => settle(resolve)();
      tx.onabort = tx.onerror = event => settle(reject)(timeout || tx.error || event?.target?.error || Error("Storage transaction aborted"));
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

    // Keep primary preferences when merging offline history.
    let merged = current || (m?.restoreId && fallback.replacedGen ? fallbackState() :
      reconcile({...fallback,events:[],sets:[]},m?.latestSafety));
    delete merged.fallbackDirty;
    // Older fallback snapshots have no dirty marker. Treat them as pending too.
    async function mergeHistory(safetyOnly) {
      merged.restoreGen = safetyOnly ? gen : Math.max(gen,fallback.restoreGen || 0);
      const changes = {prefs:{restoreGen:merged.restoreGen}};
      if (!safetyOnly && (fallback.fallbackEdits || fallback.fallbackDirty)) changes.recovery = fallback;
      const assessment = safetyOnly ? safety(storedAssessment(fallback)) : fallback.safetyReport;
      if (assessment || merged.safetyReport) {
        merged.safetyReport = latestCheckIn(merged.safetyReport,assessment);
        changes.prefs.safetyReport = merged.safetyReport;
      }
      if (!safetyOnly && validSafetyAck(fallback.safetyAck) &&
          (!merged.safetyAck || fallback.safetyAck.ts > merged.safetyAck.ts))
        changes.prefs.safetyAck = merged.safetyAck = fallback.safetyAck;
      if (!safetyOnly && fallback.lastWelcomeDate > (merged.lastWelcomeDate || ""))
        changes.prefs.lastWelcomeDate = merged.lastWelcomeDate = fallback.lastWelcomeDate;
      if (!safetyOnly && fallback.limitDecision?.decidedAt > (merged.limitDecision?.decidedAt || 0))
        changes.prefs.limitDecision = merged.limitDecision = fallback.limitDecision;
      if (!safetyOnly) for (const key of ["events","sets"]) {
        const have = new Set(merged[key].map(r => r.id));
        changes[key] = fallback[key].filter(r => !have.has(r.id));
        merged[key] = merged[key].concat(changes[key]);
      }
      await commitLocked(merged,changes,false,gen,{mergingHistory:true});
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
    const conflict = () => Object.assign(Error("Set has changed. Reopen the day."),{name:"SetConflict"});
    state.figure = state.figure === "female" ? "female" : "male";
    const {events,sets,fallbackDirty,fallbackEdits,replacedGen,...prefs} = state;
    const edit = changes.editPref;
    const mergePrefs = saved => {
      const next = {...(saved || prefs),...changes.prefs};
      if (edit) next[edit.key] = edit.update(next[edit.key] || []);
      if (changes.recovery) recoverLibrary(next,changes.recovery);
      if (changes.prefs?.safetyReport && saved?.safetyReport)
        next.safetyReport = latestCheckIn(saved.safetyReport,next.safetyReport);
      return localState(next);
    };
    function check(saved,history,original) {
      const gen = saved?.restoreGen ?? generation();
      if ((!replace || replacedGen) && (gen !== expectedRestoreGen ||
          saved?.restoreId && saved.restoreId !== (replacedGen && replace ? priorId : state.restoreId)))
        throw Object.assign(Error("History restored"),{name:"AbortError"});
      const m = guarded && marker();
      const fallback = db && guarded ? JSON.parse(localStorage.getItem(fallbackKey)) : null;
      const a = guarded && latestCheckIn(storedAssessment(saved,history),latestCheckIn(storedAssessment(fallback),m?.latestSafety));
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
          throw Object.assign(Error("Review updated red flags"),{name:"SafetyChanged"});
      }
      const hold = m?.corrupt || saved?.storageSafetyHold || !saved && m?.initialized;
      if (changes.welcomeFrom !== undefined) {
        // A partial report must never overwrite a newer check-in from another tab.
        if (saved?.lastWelcomeDate === changes.prefs.lastWelcomeDate)
          throw Object.assign(Error("Already welcomed"),{name:"AbortError"});
        if (hold || a?.id !== changes.welcomeFrom?.id || a?.ts !== changes.welcomeFrom?.ts)
          throw Object.assign(Error("Check-in changed"),{name:"SafetyChanged"});
      }
      const checkingIn = changes.prefs?.storageSafetyHold === false && !changes.sets?.length &&
        changes.events?.length === 1 && changes.events[0].k === "assess" && changes.events[0].meta?.date;
      // Resolve against durable data inside the transaction. An old tab cannot
      // apply a choice to a newer report or supply its own clearance with a move.
      if (training && changes.prefs?.limitDecision && !checkInLimit(a,changes.prefs.limitDecision)?.choice)
        throw Object.assign(Error("Check-in changed"),{name:"SafetyChanged"});
      const decision = fallback?.limitDecision?.decidedAt > (saved?.limitDecision?.decidedAt || 0)
        ? fallback.limitDecision : saved?.limitDecision;
      const limit = guided && checkInLimit(a,decision);
      const shorter = changes.guided ? changes.guided === "shorter" :
        changes.events?.every(e=>e.src === "lb" && e.meta?.key?.startsWith("g-"));
      if (guided && (saved?.safetyAck?.mode === "tracking_only" ||
          limit && limit.choice !== "ignore" && (limit.kind === "pause" || !shorter)))
        throw Object.assign(Error("Guided exercise paused"),{name:"SafetyAlert"});
      if ((training || guided) && (hold && !checkingIn || flagged(a)))
        throw Object.assign(Error("Safety alert active"),{name:"SafetyAlert"});
      // A second tab may finish the same move while this tab is counting down.
      const move = guided && changes.events?.find(e=>e.k==="move" && e.meta?.key);
      if (move && activeRecords(history || [],[]).events.some(e=>e.k==="move" && e.date===move.date &&
          e.src===move.src && e.meta?.key===move.meta.key && e.meta.index===move.meta.index && e.ref===move.ref))
        throw Object.assign(Error("Move already recorded"),{name:"AbortError"});
      if (sourceId != null && (!original || history.some(e => e.k==="delete" && e.ref===sourceId))) throw conflict();
    }
    if (!db) {
      const prior = JSON.parse(localStorage.getItem(fallbackKey));
      if (!prior && full && !replace) state.restoreGen = expectedRestoreGen = Math.max(generation(),expectedRestoreGen);
      const durable = fallbackState(prior);
      if (!prior && full && !replace && !state.restoreId) state.restoreId = durable.restoreId;
      check(durable,durable.events,sourceId != null && durable.sets.some(s => s.id === sourceId));
      const saved = !full && durable;
      const next = full ? state : mergePrefs(saved);
      if (saved) {
        trackLibraryEdits(saved,next,changes);
        for (const key of ["events","sets"]) {
          const rows = new Map(saved[key].map(row => [row.id,row]));
          for (const row of changes[key] || []) rows.set(row.id,row);
          next[key] = [...rows.values()];
        }
      }
      if (replace) next.replacedGen = next.restoreGen;
      if (!replace) reconcile(next,storedAssessment(durable));
      localStorage.setItem(fallbackKey,JSON.stringify({...next,fallbackDirty:true}));
      rememberSafety(next,full ? null : changes);
      if (!full) {
        reconcile(state,storedAssessment(next));
        if (next.storageSafetyHold) state.storageSafetyHold = true;
      }
      return edit && next[edit.key];
    }
    const tx = db.transaction(stores,"readwrite");
    // IDB executes these reads in order, under the same lock as the writes below.
    const history = (guarded || sourceId != null) && tx.objectStore("events").getAll();
    const original = sourceId != null && tx.objectStore("sets").get(sourceId);
    const kv = tx.objectStore("kv"), prior = kv.get("state");
    let failure, updated, expired = false;
    prior.onsuccess = () => {
      if (expired) return;
      try {
        const saved = prior.result?.value;
        check(saved,history?.result,original?.result);
        write(saved);
      } catch (error) { failure = error; tx.abort(); }
    };
    function write(saved) {
      for (const name of ["events","sets"]) {
        const store = tx.objectStore(name);
        if (replace) store.clear();
        for (const row of changes[name] || []) store.put(row);
      }
      if (full) kv.put({id:"state",value:prefs});
      else if (!saved || changes.prefs || edit) {
        updated = mergePrefs(saved);
        kv.put({id:"state",value:updated});
      }
    }
    try { await finished(tx,() => { expired = true; }); }
    catch (error) { throw failure || error; }
    if (changes.recovery) for (const key of libraryKeys) state[key] = updated[key];
    if (full || changes.events?.length || changes.sets?.length || changes.prefs?.safetyReport)
      rememberSafety(full ? state : updated || prior.result?.value,full ? null : changes);
    if (replace) remember(state.restoreGen);
    return edit && updated[edit.key];
  }
  return {read,commit};
}
