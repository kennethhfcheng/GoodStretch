import { effects } from "./context.js";
import { consumeOccurrence, occurrences } from "./csv.js";
import { DATA } from "./data.js";
import { t } from "./i18n.js";
import { standardPlates } from "./lift-tools.js";
import {
  latestCheckIn, localState, migrateV2, safetyAcknowledgment, storedAssessment, uid,
  validSafetyAck, sameReport, withMarker
} from "./model.js";
import { activeRecords, checkInLimit, flexionSensitive } from "./rules.js";

function offlinePlateEdits(saved) {
  // Legacy fallback snapshots expanded untouched denominations to 99.
  // A recorded reset (null) or explicit edit to 99 still takes precedence.
  if (saved.plateEdits!==undefined) return saved.plateEdits;
  return Object.fromEntries(Object.entries(saved.plateInventory || {}).filter(([,pairs])=>pairs!==99));
}
const routineKey = r => r?.id ? "id:"+r.id : "name:"+routineName(r);
const customKey = x => String(typeof x === "string" ? x : x?.exercise || "").toLowerCase();
const routineName = row => String(row?.name || "").trim().toLowerCase();
// Both Lift journal formats may coexist after an offline upgrade.
const libraryKey = {custom:customKey,routines:routineKey,stretchRoutines:r=>r.id};
const libraryRows = (key,rows) => new Map((rows || []).map(row=>[libraryKey[key](row),row]));
// Older clients wrote bare IDs. Resolve ambiguous legacy deletions against
// primary rows only when recovering the journal.
function journalKeys(key,ids,deletedFrom) {
  if (key==="custom") return ids?.map(customKey);
  if (key==="routines") return ids?.map(id=>{
    if (/^(id|name):/.test(id)) return id;
    // Before namespaces, a deletion could also refer to an ID-less name.
    const byId = "id:"+id;
    return deletedFrom && !deletedFrom.has(byId) ? "name:"+String(id).toLowerCase() : byId;
  });
  return ids;
}
const priorEdits = (s,key) => journalKeys(key,s.fallbackEdits?.[key]) || [];
function recoverLibrary(base,fallback,key,journal,deleted) {
  const saved = libraryRows(key,base[key]), offline = libraryRows(key,fallback[key]);
  const old = key!=="stretchRoutines" && fallback.fallbackEdits;
  const removals = journalKeys(key,deleted,saved);
  const edits = new Set(priorEdits(fallback,key));
  // A pre-journal Lift snapshot proves additions only. Never overwrite a
  // matching primary row unless the fallback recorded an explicit edit.
  const legacy = old?.legacy || key!=="stretchRoutines" && !old && journal===undefined;
  for (const id of journalKeys(key,journal) ?? (key==="stretchRoutines" ? offline.keys() : [])) edits.add(id);
  for (const id of edits) {
    if (!offline.has(id)) saved.delete(id);
    else if (saved.has(id)) saved.set(id,offline.get(id));
  }
  for (const id of removals || []) { saved.delete(id); offline.delete(id); }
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
  return [...saved.values()];
}

function journalLibrary(saved,next,key,edited,deleted) {
  const before = libraryRows(key,saved[key]), after = libraryRows(key,next[key]);
  const legacy = key!=="stretchRoutines" && saved.fallbackEdits;
  const journal = journalKeys(key,saved[edited]);
  if (!journal && !legacy && key!=="stretchRoutines") next.fallbackEdits = {legacy:true};
  const edits = new Set(journal ?? (key==="stretchRoutines" ? before.keys() : []));
  // Carry forward ambiguous legacy tombstones until primary rows are available.
  const prior = deleted && saved[deleted] || [];
  const removed = new Map(journalKeys(key,prior).map((id,i)=>[id,prior[i]]));
  for (const id of priorEdits(saved,key)) {
    if (before.has(id)) edits.add(id);
    else removed.set(id,id);
  }
  for (const id of before.keys()) if (!after.has(id)) removed.set(id,id);
  for (const [id,row] of after) {
    removed.delete(id);
    if (JSON.stringify(before.get(id))!==JSON.stringify(row)) edits.add(id);
  }
  const encode = id => key==="routines" ? id.replace(/^id:(?!(id|name):)/,"") : id;
  next[edited] = [...edits].filter(id=>after.has(id)).map(encode);
  // A replay must not reinterpret a deleted ID as an ID-less name.
  if (deleted) next[deleted] = [...removed.values()];
}

const sessionKey = e => JSON.stringify([e.date,e.src,e.meta?.key]);

// A surviving session needs coverage at each index, possibly from a redo.
function protectedMoveIds(history,deletes) {
  const ids = new Set(deletes.map(e=>e.ref));
  const active = activeRecords(history,[]).events;
  const completed = new Map();
  for (const e of active) if (e.k==="session" && !ids.has(e.id)) completed.set(sessionKey(e),new Set());
  for (const e of active) if (e.k==="move" && !ids.has(e.id)) completed.get(sessionKey(e))?.add(e.meta?.index);
  const blocked = new Set();
  for (const e of active) if (e.k==="move" && ids.has(e.id)) {
    const indices = completed.get(sessionKey(e));
    if (indices && !indices.has(e.meta?.index)) blocked.add(e.id);
  }
  return blocked;
}

function dailyMoves({day,gentle,key}) {
  return (gentle || key.startsWith("g-") ? DATA.gentleDay :
    DATA.weeks.find(w=>day>=w.days[0] && day<=w.days[1]))?.moves;
}

function sessionTotal({src,meta}) {
  const {total,moves} = meta;
  for (const count of [total,Array.isArray(moves) ? moves.length : moves])
    if (Number.isInteger(count) && count>0) return count;
  if (src==="lb" && meta.day) return dailyMoves(meta)?.length;
}

function coversMoves(indices,total) {
  if (indices.size<total) return false;
  for (let i=0;i<total;i++) if (!indices.has(i)) return false;
  return true;
}

function dailySession({k,src,ref,meta}) {
  return k==="session" && src==="lb" && ref!=="lb-done" && meta?.day &&
    (meta.key==="d-"+meta.day || meta.key==="g-"+meta.day);
}

// IDs identify writes, not completions. Apply tombstones before matching
// logical moves so a legitimate redo can replace a previously undone move.
function mergeCompletions(next,incoming,prefs) {
  if (!incoming.some(e=>e.k==="move" || e.k==="session" || e.k==="delete")) return incoming;
  // A stale offline Undo may arrive after recovery completed a split session.
  const deletes = incoming.filter(e=>e.k==="delete");
  if (deletes.length) {
    const blocked = protectedMoveIds(next.events.concat(incoming.filter(e=>e.k!=="delete")),deletes);
    incoming = incoming.filter(e=>e.k!=="delete" || !blocked.has(e.ref));
  }
  const added = new Set(incoming), skipped = new Set(), groups = new Map();
  const days = new Set(), completed = [];
  for (const e of activeRecords(next.events.concat(incoming),[]).events) {
    if (!e.meta?.key || e.k!=="move" && e.k!=="session") continue;
    const key = sessionKey(e);
    if (!groups.has(key)) groups.set(key,{moves:new Set(),indices:new Set()});
    const group = groups.get(key);
    if (e.k==="session") {
      if (group.session && added.has(e)) skipped.add(e);
      else if (!added.has(e) && e.src==="lb") days.add(e.date);
      group.session ??= e;
      continue;
    }
    const {index,total} = e.meta;
    const move = JSON.stringify([index,e.ref]);
    if (group.moves.has(move) && added.has(e)) {
      skipped.add(e);
      continue;
    }
    group.moves.add(move);
    group.indices.add(index);
    if (Number.isInteger(total) && total>0) group.template = e;
    if (added.has(e)) group.touched = true;
    if (!group.last || e.ts>group.last.ts) group.last = e;
  }
  const credits = [];
  for (const {session,indices,template,touched,last} of groups.values()) {
    if (session ? !added.has(session) : !touched || !template) continue;
    // v2 checks have no move events and belong only to the original round.
    const source = session || template;
    const checked = next.checkedMoves?.[source.meta.key];
    if (source.src==="lb" && Array.isArray(checked) && /^[dg]-\d+$/.test(source.meta.key))
      dailyMoves(source.meta)?.forEach((move,i)=>{ if (checked.includes(move.id)) indices.add(i); });
    if (session) {
      // An Undo on the other backend can invalidate an offline completion.
      const total = template?.meta.total ?? sessionTotal(session);
      if (total && !coversMoves(indices,total)) skipped.add(session);
      else completed.push(session);
      continue;
    }
    const {key,total,sessionRef,title,day,gentle,sessionSeconds} = template.meta;
    if (!coversMoves(indices,total)) continue;
    const {date,src,ts} = last;
    const credit = {id:uid(),date,src,ts,k:"session",ref:sessionRef,
      meta:{key,total,title,day,gentle,seconds:sessionSeconds}};
    completed.push(credit);
    credits.push(credit);
  }
  const merged = incoming.filter(e=>!skipped.has(e)).concat(credits);
  if (deletes.length) {
    // Only reverse an advance already committed by an earlier recovery.
    const removed = new Set(deletes.map(e=>e.ref));
    const undone = activeRecords(next.events,[]).events.find(e=>removed.has(e.id) && dailySession(e) &&
      e.meta.day<next.currentDay && next.currentDay===Math.min(30,e.meta.day+1));
    if (undone) {
      const day = undone.meta.day;
      const remaining = activeRecords(next.events.concat(merged),[]).events;
      if (!remaining.some(e=>e.k==="session" && e.src==="lb" && e.meta?.day>=day))
        prefs.currentDay = next.currentDay = day;
    }
  }
  for (const session of completed.sort((a,b)=>a.date.localeCompare(b.date))) {
    const {date,meta:{day}} = session;
    if (dailySession(session) && !days.has(date) && day===next.currentDay) {
      days.add(date);
      prefs.currentDay = next.currentDay = Math.min(30,day+1);
    }
  }
  return merged;
}

// A legacy marker and its snapshot can both lack the trigger. Same-day
// Welcome reuses the report ID, while overnight Welcome omits current pain.
function welcomeAssessment(primary,fallback,welcome=storedAssessment(fallback)) {
  if (primary?.trigger && welcome && welcome.trigger===undefined &&
      welcome.date===fallback.lastWelcomeDate && welcome.morningStiffness!=null &&
      (welcome.id===primary.id && welcome.date===primary.date ||
       welcome.backPain==null && welcome.pain==null))
    return {...welcome,trigger:primary.trigger};
  return welcome;
}

function cleanJournals(s) {
  for (const key of ["fallbackDirty","fallbackEdits","replacedGen","sensitivityEdited","sensitivityAt",
    "swipeEdited","customEdits","routineEdits","routineDeleted","stretchEdits","stretchDeleted","plateEdits","noteEdits"])
    delete s[key];
  return s;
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
    const latest = withMarker(current,external);
    if (latest!==current && (!sameReport(current,latest) || current.trigger!==latest.trigger ||
        JSON.stringify(current.redFlags)!==JSON.stringify(latest.redFlags))) {
      s.safetyReport = latest;
    }
    return s;
  }
  function rememberSafety(s,delta,replace) {
    let latestSafety;
    try {
      const rows = db && delta || s;
      const flexion = pendingFlexion(s), sensitivityChanged = delta?.prefs?.sensitivity!==undefined;
      if (!s?.swipeAt && !flexion && !sensitivityChanged && !validSafetyAck(s?.safetyAck) && delta?.prefs?.safetyAck===undefined &&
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
      // Reads and unrelated writes can come from the older backend.
      let swipe = previous?.swipe;
      if (s?.swipeAt && s.swipeAt>=(swipe?.ts || 0)) {
        const {date,baseKey,round} = s.swipeSession || {};
        swipe = {date,baseKey,round,cleared:!s.swipeSession,ts:s.swipeAt};
      }
      localStorage.setItem(safetyKey,JSON.stringify({initialized:true,latestSafety,latestSafetyId:a?.id,swipe,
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
            // A committing write can no longer abort. Its terminal event
            // determines whether retrying would duplicate the edit.
            if (onTimeout) { timedOut = false; return; }
          }
        }
        onTimeout?.();
        settle(reject)(Error(t("Storage transaction timed out")));
      }, 4000);
      tx.oncomplete = () => settle(resolve)();
      tx.onabort = tx.onerror = event => settle(reject)(timedOut ? Error(t("Storage transaction timed out")) :
        (tx.error || event?.target?.error || Error(t("Storage transaction aborted"))));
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
      const applyMerge = (base,primaryReport) => {
        const next = {...base};
        delete next.fallbackDirty;
        const baseGen = base.restoreGen ?? gen;
        next.restoreGen = safetyOnly ? baseGen : Math.max(baseGen,fallback.restoreGen || 0);
        const prefs = {restoreGen:next.restoreGen};
        const report = storedAssessment(fallback);
        const welcome = welcomeAssessment(primaryReport,fallback,report);
        if (welcome!==report) {
          for (const a of [report,fallback.safetyReport,...fallback.events.filter(e=>e.k==="assess").map(e=>e.meta)])
            if (sameReport(a,welcome)) a.trigger = welcome.trigger;
          next.safetyReport = withMarker(next.safetyReport,safety(welcome));
        }
        const assessment = safetyOnly ? safety(welcome) : fallback.safetyReport;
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
        if (pendingFlexion(fallback) && (!safetyOnly || fallback.sensitivityAt>(base.replacedAt || 0)))
          prefs.sensitivity=next.sensitivity=fallback.sensitivity;
        let sets = [], events = [];
        if (!safetyOnly) {
          if (fallback.swipeEdited && (fallback.swipeAt || 0)>=(next.swipeAt || 0)) {
            prefs.swipeSession = next.safetyAck?.mode==="tracking_only" ? null : fallback.swipeSession;
            prefs.swipeAt = fallback.swipeAt || 0;
          }
          prefs.stretchRoutines = recoverLibrary(next,fallback,"stretchRoutines",fallback.stretchEdits,fallback.stretchDeleted);
          prefs.custom = recoverLibrary(next,fallback,"custom",fallback.customEdits);
          prefs.routines = recoverLibrary(next,fallback,"routines",fallback.routineEdits,fallback.routineDeleted);
          prefs.exerciseNotes = {...next.exerciseNotes};
          for (const key of fallback.noteEdits ?? Object.keys(fallback.exerciseNotes)) {
            if (Object.hasOwn(fallback.exerciseNotes,key)) prefs.exerciseNotes[key] = fallback.exerciseNotes[key];
            else delete prefs.exerciseNotes[key];
          }
          const edits = offlinePlateEdits(fallback);
          if (edits===null) prefs.plateInventory = fallback.plateInventory;
          else if (Object.keys(edits).length)
            prefs.plateInventory = {...(next.plateInventory ?? standardPlates),...edits};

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
          events=mergeCompletions(next,events,prefs);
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
        cleanJournals(merged);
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
  function checkCancelled(changes) {
    if (changes.cancelled?.()) throw Object.assign(Error("Cancelled"),{name:"AbortError"});
  }
  async function commit(state, changes = state, replace = false, expectedRestoreGen = state.restoreGen ?? 0) {
    checkCancelled(changes);
    // Accept the single-preference edit contract alongside compound edits.
    const edit = changes.editPref;
    if (edit) {
      const prefs = {...changes.prefs};
      changes = {...changes,prefs,edit:saved=>{prefs[edit.key] = edit.update(saved[edit.key] || []);}};
    }
    const result = await locked(() => commitLocked(state,changes,replace,expectedRestoreGen));
    return edit ? changes.prefs[edit.key] : result;
  }
  async function commitLocked(state, changes, replace, expectedRestoreGen,{priorId,mergingHistory} = {}) {
    checkCancelled(changes);
    const full = replace || changes === state;
    const {sourceId,training,flagReview} = full ? {} : changes;
    // Recovery copies already committed history. Today's limit applies to new activity.
    const guided = !full && !mergingHistory && (changes.guided || changes.events?.some(e=>["move","session"].includes(e.k)));
    const deletes = !full && changes.events?.filter(e=>e.k==="delete");
    const undoSwipe = deletes?.length && changes.prefs?.swipeSession;
    const swipeWrite = full ? replace || state.swipeSession!==undefined : changes.prefs?.swipeSession!==undefined;
    const guarded = training || guided || undoSwipe || replace || flagReview !== undefined;
    const conflict = () => Object.assign(Error(t("Set has changed. Reopen the day.")),{name:"SetConflict"});
    const checkInChanged = () => Object.assign(Error(t("Check-in changed")),{name:"SafetyChanged"});
    state.figure = state.figure === "female" ? "female" : "male";
    const {events,sets,replacedGen,...prefs} = state;
    cleanJournals(prefs);
    const mergePrefs = saved => {
      const next = {...(saved || prefs),...changes.prefs};
      if (changes.prefs?.safetyReport && saved?.safetyReport)
        next.safetyReport = withMarker(saved.safetyReport,next.safetyReport);
      return localState(db ? cleanJournals(next) : next);
    };
    function check(saved,history,original,storedSets) {
      const gen = saved?.restoreGen ?? generation();
      if ((!replace || replacedGen) && (gen !== expectedRestoreGen ||
          saved?.restoreId && saved.restoreId !== (replacedGen && replace ? priorId : state.restoreId)))
        throw Object.assign(Error(t("History restored")),{name:"AbortError"});
      const m = (guarded || swipeWrite) && marker();
      const fallback = db && (guarded || swipeWrite || deletes?.length) ? JSON.parse(localStorage.getItem(fallbackKey)) : null;
      const pendingFallback = fallback?.fallbackDirty!==false ? fallback : null;
      const ack = (guided || undoSwipe) && newestAck(saved,pendingFallback,m);
      const primary = guarded && storedAssessment(saved,history);
      const stored = guarded && withMarker(primary,welcomeAssessment(primary,fallback));
      const a = guarded && withMarker(stored,m?.latestSafety);
      if (replace) {
        prefs.restoreGen = state.restoreGen = replacedGen || Math.max(gen,expectedRestoreGen)+1;
        prefs.restoreId = state.restoreId = replacedGen && state.restoreId || uid();
        prefs.replacedAt = state.replacedAt = replacedGen && state.replacedAt ||
          Math.max(Date.now(),(saved?.replacedAt || 0)+1,(fallback?.replacedAt || 0)+1,(fallback?.sensitivityAt || 0)+1);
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
        const partial = changes.events.find(e=>e.k==="assess")?.meta;
        if (partial && a?.trigger) partial.trigger ??= a.trigger;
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
      if (move) {
        const records = activeRecords(history || [],[]).events.filter(e=>e.date===move.date &&
          e.src===move.src && e.meta?.key===move.meta.key);
        if (records.some(e=>e.k==="session" || e.k==="move" && e.meta.index===move.meta.index && e.ref===move.ref))
          throw Object.assign(Error(t("Move already recorded")),{name:"AbortError"});
        if (changes.completeMove) {
          changes.completeMove(saved || prefs,records);
          state.events = history.concat(changes.events);
        }
      }
      if (deletes?.length) {
        if (undoSwipe && (ack?.mode==="tracking_only" || flagged(a)))
          throw Object.assign(Error(t("Safety alert active")),{name:"SafetyAlert"});
        if (undoSwipe) {
          const changed = current => !current || current.cleared || undoSwipe.baseKey!==current.baseKey ||
            undoSwipe.date!==current.date || (undoSwipe.round || 0)!==(current.round || 0);
          const at = saved?.swipeAt || 0;
          const current = !db && !saved?.swipeSession && !saved?.swipeAt ? m?.swipe : saved?.swipeSession;
          if (changed(current) || m?.swipe?.ts>at && changed(m.swipe) ||
              pendingFallback?.swipeEdited && (pendingFallback.swipeAt || 0)>=at && changed(pendingFallback.swipeSession))
            throw Object.assign(Error("Swipe changed"),{name:"AbortError"});
        }
        if (protectedMoveIds(history.concat(pendingFallback?.events || []),deletes).size)
          throw Object.assign(Error("Session completed"),{name:"AbortError"});
      }
      if (sourceId != null && (!original || history.some(e => e.k==="delete" && e.ref===sourceId))) throw conflict();
      changes.edit?.(saved || prefs);
      changes.checkImport?.(saved || prefs,history,storedSets);
      // Sequence explicit writes under the same lock, even within one millisecond.
      // History recovery keeps the original timestamp instead of minting a new one.
      if (swipeWrite) (full ? prefs : changes.prefs).swipeAt = Math.max(Date.now(),
        (saved?.swipeAt || 0)+1,(pendingFallback?.swipeAt || 0)+1,(m?.swipe?.ts || 0)+1);
    }
    if (!db) {
      const prior = JSON.parse(localStorage.getItem(fallbackKey));
      if (!prior && full && !replace) state.restoreGen = expectedRestoreGen = Math.max(generation(),expectedRestoreGen);
      const durable = fallbackState(prior,true);
      if (!prior && full && !replace && !state.restoreId) state.restoreId = durable.restoreId;
      check(durable,durable.events,sourceId != null && durable.sets.some(s => s.id === sourceId),durable.sets);
      if (!prior || prior.fallbackDirty===false) {
        cleanJournals(durable);
        Object.assign(durable,{customEdits:[],routineEdits:[],routineDeleted:[],stretchEdits:[],
          stretchDeleted:[],plateEdits:{},noteEdits:[]});
      }
      const saved = !full && durable;
      const next = full ? state : mergePrefs(saved);
      if (full && swipeWrite) next.swipeAt = prefs.swipeAt;
      if (saved) {
        if (changes.prefs?.sensitivity!==undefined)
          next.sensitivityAt = Math.max(Date.now(),(marker()?.replacedAt || 0)+1);
        next.sensitivityEdited = !!(saved.sensitivityEdited || changes.prefs?.sensitivity!==undefined ||
          prior?.fallbackDirty!==false && saved.sensitivityEdited===undefined && saved.sensitivity==="flexion");
        for (const key of ["events","sets"]) {
          const rows = new Map(saved[key].map(row => [row.id,row]));
          for (const row of changes[key] || []) rows.set(row.id,row);
          next[key] = [...rows.values()];
        }
        const p = changes.prefs || {};
        if (p.swipeSession!==undefined) next.swipeEdited = true;
        if (p.custom!==undefined) journalLibrary(saved,next,"custom","customEdits");
        if (p.routines!==undefined) journalLibrary(saved,next,"routines","routineEdits","routineDeleted");
        if (p.stretchRoutines!==undefined) journalLibrary(saved,next,"stretchRoutines","stretchEdits","stretchDeleted");
        if (p.exerciseNotes!==undefined) {
          const edits = new Set(saved.noteEdits ?? Object.keys(saved.exerciseNotes));
          for (const k of Object.keys({...saved.exerciseNotes,...next.exerciseNotes}))
            if (saved.exerciseNotes[k]!==next.exerciseNotes[k]) edits.add(k);
          next.noteEdits = [...edits];
        }
        // A reset (null) replaces the map. Otherwise record just the edited weight.
        if (p.plateInventory!==undefined)
          next.plateEdits=changes.plate && saved.plateEdits!==null
            ? {...offlinePlateEdits(saved),[changes.plate]:next.plateInventory[changes.plate]} : null;
      }
      if (replace) next.replacedGen = next.restoreGen;
      if (!replace) reconcile(next,storedAssessment(durable));
      checkCancelled(changes);
      localStorage.setItem(fallbackKey,JSON.stringify({...next,fallbackDirty:true}));
      if (swipeWrite) state.swipeAt = next.swipeAt;
      rememberSafety(next,full ? null : changes,replace);
      if (!full) {
        reconcile(state,storedAssessment(next));
        if (next.storageSafetyHold) state.storageSafetyHold = true;
      }
      return;
    }
    const tx = db.transaction(stores,"readwrite");
    // IDB executes these reads in order, under the same lock as the writes below.
    const history = (guarded || deletes?.length || sourceId != null || changes.checkImport || mergingHistory) && tx.objectStore("events").getAll();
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
          const delta = mergingHistory(latest,storedAssessment(saved,history.result));
          changes.prefs = delta.prefs;
          changes.sets = delta.sets;
          changes.events = delta.events;
          mergedPrefs = mergePrefs(saved);
          mergedResult = reconcile({...mergedPrefs,events:delta.next.events,sets:delta.next.sets},m?.latestSafety);
          if (latest.storageSafetyHold) mergedResult.storageSafetyHold = true;
        }
        checkCancelled(changes);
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
    if (swipeWrite) state.swipeAt = full ? prefs.swipeAt : changes.prefs.swipeAt;
    if (full || swipeWrite || changes.events?.length || changes.sets?.length || changes.prefs?.safetyReport ||
        changes.prefs?.sensitivity!==undefined || changes.prefs?.safetyAck!==undefined)
      rememberSafety(full ? state : (mergedPrefs || mergePrefs(prior.result?.value)),full ? null : changes,replace);
    if (replace) remember(state.restoreGen);
    return mergedResult;
  }
  return {read,commit};
}
