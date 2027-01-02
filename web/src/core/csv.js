import { t } from "./i18n.js";
import { formatShortDate, setTags, validRpe } from "./lift-tools.js";
import { elapsedSeconds } from "./time.js";

export const MAX_CSV_BYTES = 5*1024*1024;
const encoder = new TextEncoder();
const header = "date,exercise,category,set_order,weight,unit,reps,warmup,rpe,tag,seconds,distance,distance_unit,calories,notes";
const formula = /^(?:[\t\r\n']|\s*[=+@-])/;
const warm = s=>!!s.warmup || s.type==="warmup" || s.type==="W";
const RECOGNIZED_HEADERS = new Set([
  "date","starttime","exercise","exercisename","exercisetitle","category",
  "unit","weightunit","reps","seconds","durationseconds","time",
  "distance","distancekm","distancemiles","distanceunit","calories",
  "settype","tag","setorder","setindex","warmup","rpe","notes","exercisenotes","comment"
]);
const isRecognizedHeader = k => RECOGNIZED_HEADERS.has(k) || /^weight(kgs?|lbs?)?$/.test(k);

export function serializeCsv(rows) {
  return rows.map(row=>row.map(value=>{
    const s = String(value ?? "");
    return formula.test(s) || /[",\r\n]/.test(s) ? '"'+(formula.test(s) ? "'" : "")+s.replaceAll('"','""')+'"' : s;
  }).join(",")).join("\r\n");
}

function csvRows(sets) {
  const counts = new Map();
  return sets.map(s=>{
    const key = JSON.stringify([s.date,s.exercise]);
    const n = (counts.get(key)||0)+1;
    counts.set(key,n);
    return [s.date,s.exercise,s.category,n,s.weightKg,"kg",s.reps,+warm(s),s.rpe,s.tag,s.seconds,s.distance,s.distanceUnit,s.calories,s.notes];
  });
}

export function exportLiftCsv(sets) {
  return serializeCsv([header.split(","),...csvRows(sets)]);
}

export function exportLiftCsvParts(sets, maxBytes = MAX_CSV_BYTES) {
  const headerBytes = encoder.encode(header).length;
  if (headerBytes > maxBytes) throw Error(t("CSV exceeds 5 MB"));
  const rows = csvRows(sets);
  if (!rows.length) return [header];
  // Split strictly in chronological order; csvRows() already assigned stable
  // 1-based set_order per (date, exercise), so multipart sequential import
  // stays lossless and preserves exact set order without regrouping.
  const parts = [];
  let chunk = [header], bytes = headerBytes;
  for (let i = 0; i < rows.length; i++) {
    const line = serializeCsv([rows[i]]);
    const lineBytes = encoder.encode(line).length + 2;
    if (headerBytes + lineBytes > maxBytes) throw Error(t("CSV exceeds 5 MB"));
    if (bytes + lineBytes > maxBytes && chunk.length > 1) {
      parts.push(chunk.join("\r\n"));
      chunk = [header];
      bytes = headerBytes;
    }
    chunk.push(line);
    bytes += lineBytes;
  }
  if (chunk.length > 1) parts.push(chunk.join("\r\n"));
  return parts;
}

export function parseCsv(text) {
  if (text.length>MAX_CSV_BYTES || encoder.encode(text).length>MAX_CSV_BYTES) throw Error(t("CSV exceeds 5 MB"));
  const rows = [];
  let row = [], field = "", quoted = false, closed = false;
  for (let i=text.charCodeAt(0)===0xfeff ? 1 : 0;i<=text.length;i++) {
    const c = text[i];
    if (quoted) {
      if (c===undefined) throw Error(t("Invalid CSV"));
      if (c!=='"') field+=c;
      else if (text[i+1]==='"') { field+='"'; i++; }
      else { quoted=false; closed=true; }
    } else if (c==="," || c==="\r" || c==="\n" || c===undefined) {
      row.push(field);
      field=""; closed=false;
      if (c!==",") {
        if (row.length>1 || row[0].trim()) rows.push(row);
        row=[];
        if (c==="\r" && text[i+1]==="\n") i++;
      }
    } else if (closed || c==='"' && field) throw Error(t("Invalid CSV"));
    else if (c==='"') quoted=true;
    else field+=c;
  }
  return rows;
}

// Compare civil dates without shifting a workout across midnight.
function csvDate(value) {
  const iso = value.match(/^(\d{4})[-/](\d\d?)[-/](\d\d?)(?=T|\s|$)/);
  const words = value.replace(/^([a-z]+) (\d\d?), /i,"$2 $1 ").match(/^(\d\d?) ([a-z]{3,9}) (\d{4})\b/i);
  if (!iso && !words) return "";
  const months = "jan feb mar apr may jun jul aug sep oct nov dec";
  const [y,m,d] = iso ? iso.slice(1) : [words[3],1+months.split(" ").indexOf(words[2].slice(0,3).toLowerCase()),words[1]];
  const day = [y,m,d].map(s=>String(s).padStart(2,"0")).join("-");
  return formatShortDate(day) ? day : "";
}

const number = value=>!value ? null : /^(?:\d+\.?\d*|\.\d+)$/.test(value) && Number.isFinite(+value) ? +value : NaN;
const milli = n=>Math.round((n||0)*1000);
export const signature = s=>JSON.stringify([s.date,s.exercise,milli(s.weightKg),s.reps||0,warm(s),s.seconds||0,s.notes||"",
  s.distance||null,s.distanceUnit||"",s.calories??null,s.rpe??null,s.tag||""]);

export function occurrences(sets) {
  const counts = new Map();
  const ordered = new Map(), unordered = new Map(), orderedKeys = new Map();
  for (const s of sets) {
    const key = signature(s);
    counts.set(key, (counts.get(key) || 0) + 1);
    if (Number.isSafeInteger(s.setOrder)) {
      const okey = key + "#" + s.setOrder;
      if (!ordered.has(okey)) {
        const list = orderedKeys.get(key) || [];
        list.push(okey);
        orderedKeys.set(key, list);
      }
      ordered.set(okey, (ordered.get(okey) || 0) + 1);
    } else {
      unordered.set(key, (unordered.get(key) || 0) + 1);
    }
  }
  counts.ordered = ordered;
  counts.unordered = unordered;
  counts.orderedKeys = orderedKeys;
  return counts;
}

// Each existing occurrence can cancel only one identical incoming set.
// When incoming rows carry setOrder (GoodStretch / Strong / Hevy), match the
// exact (signature, setOrder) first, then fall back to unordered legacy sets so
// multipart splits of identical sets never collide across part boundaries.
export function consumeOccurrence(counts,s) {
  const key = signature(s);
  const total = counts.get(key);
  if (!total) return false;
  if (Number.isSafeInteger(s.setOrder) && counts.ordered) {
    const okey = key + "#" + s.setOrder;
    const on = counts.ordered.get(okey);
    if (on) {
      counts.ordered.set(okey, on - 1);
      counts.set(key, total - 1);
      return true;
    }
    const un = counts.unordered.get(key);
    if (un) {
      counts.unordered.set(key, un - 1);
      counts.set(key, total - 1);
      return true;
    }
    return false;
  }
  if (counts.unordered) {
    const un = counts.unordered.get(key);
    if (un) {
      counts.unordered.set(key, un - 1);
      counts.set(key, total - 1);
      return true;
    }
    const list = counts.orderedKeys?.get(key) || [];
    for (const okey of list) {
      const on = counts.ordered.get(okey);
      if (on) {
        counts.ordered.set(okey, on - 1);
        counts.set(key, total - 1);
        return true;
      }
    }
    return false;
  }
  counts.set(key, total - 1);
  return true;
}

export function parseImportCsv(text,{existing=[],unit="kg"}={}) {
  const [columns=[],...rows] = parseCsv(text);
  const keys = columns.map(s=>s.toLowerCase().replace(/[^a-z]/g,""));
  const has = key=>keys.includes(key);
  const format = has("exercisetitle") && has("starttime") ? "Hevy" :
    has("date") && has("exercisename") ? "Strong" : has("date") && has("exercise") ?
      has("warmup") && has("unit") ? "GoodStretch" : "FitNotes" : "";
  if (!format || !["reps","time","seconds","durationseconds","distance","distancekm","distancemiles"].some(has))
    throw Error(t("Unsupported CSV format"));
  const seenHeaders = new Set();
  for (const k of keys) {
    if (!isRecognizedHeader(k)) continue;
    if (seenHeaders.has(k)) throw Error(t("CSV contains duplicate column headers"));
    seenHeaders.add(k);
  }
  const counts = occurrences(existing), sets = [], names = new Set();
  let duplicates=0, invalid=0, first="", last="";
  for (const row of rows) {
    if (row.length!==keys.length) { invalid++; continue; }
    const values = Object.create(null);
    keys.forEach((k,i)=>{
      const v=row[i];
      values[k]=format==="GoodStretch" && v.startsWith("'") && formula.test(v.slice(1)) ? v.slice(1) : v;
    });
    const get = (...args)=>args.map(k=>values[k]?.trim()).find(Boolean)||"";
    const date=csvDate(get("date","starttime")), exercise=get("exercise","exercisename","exercisetitle");
    const weightKey=keys.find(k=>/^weight(kgs?|lbs?)?$/.test(k) && get(k));
    const weight=weightKey ? number(get(weightKey)) : null, reps=number(get("reps"));
    const u=(get("unit","weightunit") || weightKey?.slice(6) || unit).toLowerCase();
    const seconds=elapsedSeconds(get("seconds","durationseconds","time").replace(/^(\d+)\.0+$/,"$1"));
    const distance=number(get("distancekm","distancemiles","distance")), calories=number(get("calories"));
    const distanceUnit=get("distancekm") ? "km" : get("distancemiles") ? "mi" : get("distanceunit").toLowerCase();
    const kind=get("settype","tag").toLowerCase();
    const setOrder = number(get("setorder","setindex"));
    const warmup=/^(1|true|yes|w|warmup)$/i.test(get("warmup","settype")) || /^(w|warmup)$/i.test(get("setorder"));
    const tag=warmup || !kind || kind==="normal" ? undefined : kind;
    const rpe=number(get("rpe")) ?? undefined;
    const weightKg = weight==null && !reps ? null : +((weight||0)*(u.startsWith("lb") ? .45359237 : 1)).toFixed(6);
    if (!date || !exercise || ["__proto__","constructor","prototype"].includes(exercise) ||
        !/^(kgs?|lbs?)$/.test(u) || [weight,distance,calories].some(Number.isNaN) ||
        weightKg!=null && weightKg>10000 ||
        !Number.isSafeInteger(seconds) || reps!=null && !Number.isSafeInteger(reps) || !(reps || distance || seconds) ||
        rpe!=null && !validRpe(rpe) || tag && !Object.hasOwn(setTags,tag)) { invalid++; continue; }
    const s = {date,exercise,category:get("category") || (reps ? "Strength" : "Cardio"),
      weightKg,
      reps:reps||null,seconds,distance:distance||null,distanceUnit,calories,notes:values.notes || values.exercisenotes || values.comment || "",
      warmup,rpe,tag,setOrder:Number.isSafeInteger(setOrder) ? setOrder+(format==="Hevy" ? 1 : 0) : undefined};
    if (consumeOccurrence(counts,s)) { duplicates++; continue; }
    sets.push(s);
    names.add(exercise);
    if (!first || date<first) first=date;
    if (date>last) last=date;
  }
  return {format,sets,duplicates,invalid,exercises:names.size,first,last};
}
