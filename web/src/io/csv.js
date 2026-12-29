import { computeBests, liftTags } from "../core/rules.js";

const fitHeader = ["Date","Exercise","Category","Weight (kgs)","Reps","Distance","Distance Unit","Time"];
export function parseCSV(text) {
  const rows = [];
  let quoted = false, row = [], field = "";
  text = text.replace(/^\uFEFF/,"");
  function endRow() {
    row.push(field);
    if (row.some(s => s.trim())) rows.push(row);
    row = [];
    field = "";
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i+1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && !field.length) quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\r" || c === "\n") {
      endRow();
      if (c === "\r" && text[i+1] === "\n") i++;
    } else field += c;
  }
  if (quoted) throw Error("Unclosed quote in CSV");
  endRow();
  return rows;
}

export function serializeCSV(rows) {
  const safe = v => typeof v==="string" && /^[\s\u0000-\u001f]*[=+@-]/.test(v) ? "'"+v : v;
  const quote = v => /[",\r\n]/.test(v) ? '"' + String(v).replaceAll('"','""') + '"' : v;
  return rows.map(row => row.map(v => quote(safe(v ?? ""))).join(",")).join("\r\n") + "\r\n";
}

export function elapsedSeconds(value) {
  const parts = String(value || "0").split(":");
  if (parts.length > 3 || parts.some((s,i) => !/^\d+$/.test(s) || i && +s >= 60)) return NaN;
  return parts.reduce((n,p) => n * 60 + Number(p),0);
}

export function fitTime(seconds) {
  return seconds ? [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(n => String(n).padStart(2,"0")).join(":") : "";
}

export function exportFitNotes(sets, sessions = [], includeMeta = false) {
  const header = includeMeta ? [...fitHeader,"Comment"] : fitHeader;
  const rows = sets.map(s => {
    const row = [s.date,s.exercise,s.category,s.weightKg,s.reps,s.distance,s.distanceUnit,fitTime(s.seconds)];
    if (includeMeta) {
      const warmup = s.warmup || s.type === "warmup" || s.type === "W";
      // Escape working notes that would otherwise trigger the legacy warmup heuristic.
      const marker = warmup ? "[Warmup]" : /\bwarm[- ]?up\b|^\[Working\]/i.test(s.notes || "") ? "[Working]" : "";
      row.push([marker,s.notes].filter(Boolean).join(" "));
    }
    return row;
  });
  for (const e of sessions) {
    const seconds = Math.round(e.meta?.seconds);
    rows.push([e.date,String(e.meta?.title ?? "").trim() || e.ref,"Mobility","","","","",
      fitTime(Number.isSafeInteger(seconds) && seconds>0 ? seconds : 1),...(includeMeta ? [""] : [])]);
  }
  return serializeCSV([header,...rows]);
}

function fitKey(s,metadata) {
  const key = [s.date,s.exercise.trim().toLowerCase(),+s.weightKg || 0,+s.reps || 0,
    +s.distance || 0,(s.distanceUnit || "").toLowerCase(),+s.seconds || 0];
  if (metadata) key.push(Boolean(s.warmup || s.type === "warmup" || s.type === "W"),(s.notes || "").trim().toLowerCase());
  return JSON.stringify(key);
}

export function previewFitNotes(text, existing = [], events = []) {
  const unavailable = new Set(events.filter(e => e.k === "delete").map(e => e.ref));
  for (const s of existing) unavailable.add(s.id);
  const [header = [],...rows] = parseCSV(text);
  const fields = header.map(x => x.trim().toLowerCase());
  if (!fields.includes("date") || !fields.includes("exercise")) throw Error("Expected Date and Exercise columns");
  const counts = new Map(), seen = new Map(), idCounts = new Map(), sets = [];
  const metadata = fields.some(f => ["comment","notes","warmup","warm-up","warm up"].includes(f));
  for (const s of existing) {
    const key = fitKey(s,metadata);
    counts.set(key,(counts.get(key) || 0) + 1);
  }
  let duplicates = 0, invalid = 0, truncated = 0;
  rows.forEach((row,index) => {
    const get = (...names) => names.map(name => row[fields.indexOf(name)]?.trim()).find(Boolean) || "";
    const date = get("date"), exercise = get("exercise");
    const lbs = fields.includes("weight (lbs)") || /^lb/i.test(get("weight unit"));
    const weight = get("weight (kgs)","weight (kg)","weight (lbs)","weight");
    const weightKg = !weight ? null : lbs ? Math.round(+weight * 0.45359237 * 1000)/1000 : +weight;
    const seconds = elapsedSeconds(get("time")), reps = get("reps") ? +get("reps") : null;
    const distance = get("distance") ? +get("distance") : null;
    if (!exercise || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0,10) !== date || ![weightKg,reps,distance,seconds].every(v => v == null || Number.isFinite(v) && v >= 0)
        || reps != null && !Number.isInteger(reps) || !(seconds || reps || distance)) { invalid++; return; }
    const comment = get("comment","notes"), marker = get("warmup","warm-up","warm up");
    const notes = comment.replace(/^\[(Warmup|Working)\]\s*/i,"");
    if (notes.length > 2000) truncated++;
    const warmup = marker ? /^(1|true|yes|w|warm[- ]?up)$/i.test(marker) :
      !/^\[Working\]/i.test(comment) && /\bwarm[- ]?up\b/i.test(comment);
    const s = {date,exercise,category:get("category"),weightKg,reps,distance,distanceUnit:get("distance unit"),
      seconds,notes:notes.slice(0,2000).replace(/[\uD800-\uDBFF]$/,""),tags:liftTags(exercise),
      warmup,ts:date+"T00:00:00."+String(index).padStart(8,"0")};
    // Match the occurrence within a workout. Three identical sets remain three after repeat imports.
    const key = fitKey(s,metadata), occurrence = (seen.get(key) || 0) + 1;
    seen.set(key,occurrence);
    // Ordinals are independent for warmups and working sets. Never embed notes.
    const base = metadata ? fitKey(s,false)+(warmup ? ":W" : ":S") : key, ordinal = (idCounts.get(base) || 0) + 1;
    idCounts.set(base,ordinal);
    if (occurrence <= (counts.get(key) || 0)) { duplicates++; return; }
    let id = `fit:${base}:${ordinal}`;
    if (unavailable.has(id)) id += ":"+Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
    sets.push({...s,id});
  });
  const trophies = new Map();
  computeBests([...existing,...sets],trophies);
  let prs = 0;
  sets.sort((a,b) => a.ts.localeCompare(b.ts));
  for (const s of sets) if (trophies.has(s.id)) prs++;
  const workouts = new Set(sets.map(s => s.date)).size;
  const count = (n,label) => n+" "+label+(n === 1 ? "" : "s");
  const summary = [count(sets.length,"set"),count(workouts,"workout"),count(duplicates,"duplicate"),count(prs,"PR")].join(" · ");
  return {sets,workouts,duplicates,invalid,prs,summary,truncated};
}
