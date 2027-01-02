import { DATA } from "./data.js";
import { t } from "./i18n.js";
import { prescribedSeconds } from "./prescription.js";

export const stretchBounds = {hold:[5,300],rest:[0,180],sets:[1,5]};
const sides = new Set("E05 E06 E07 E08 E09 E11 E12 S01 S02 S03 S06 U03".split(" "));

const videoId=/^[\w-]{11}$/;
const bounded=(v,max)=>typeof v==="string" && v.length<=max;
const object=v=>v && typeof v==="object" && !Array.isArray(v) && Object.getPrototypeOf(v)===Object.prototype;
const check=ok=>{ if (!ok) throw Error(t("Invalid routine")); };
const timestamp=value=>{
  if (/^\d+$/.test(value)) return +value;
  const parts=/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(value);
  check(value && parts);
  return (+parts[1]||0)*3600+(+parts[2]||0)*60+(+parts[3]||0);
};
function videoFields(v) {
  check(object(v) && typeof v.id==="string" && videoId.test(v.id));
  const video={id:v.id};
  for (const k of ["start","end"]) if (v[k]!==undefined) {
    check(Number.isInteger(v[k]) && v[k]>=0 && v[k]<=43200);
    video[k]=v[k];
  }
  check(v.end===undefined || v.end>(v.start ?? 0));
  for (const k of ["title","channel"]) if (v[k]!==undefined) {
    check(bounded(v[k],200));
    video[k]=v[k];
  }
  return video;
}

export function parseYoutube(input) {
  if (object(input)) {
    check((input.url===undefined)!==(input.id===undefined));
    if (input.url===undefined) return videoFields(input);
    check(typeof input.url==="string");
    return videoFields({...parseYoutube(input.url),...input});
  }
  check(bounded(input,2048));
  const text=input.trim();
  if (videoId.test(text)) return {id:text};
  let url;
  try { url=new URL(/^https?:\/\//i.test(text) ? text : "https://"+text); }
  catch { check(false); }
  const host=url.hostname.replace(/^www\./,""), q=url.searchParams;
  const path=url.pathname.replace(/^(\/(?:shorts|embed)\/[\w-]{11})\/$/,"$1");
  check(["v","start","end","t"].every(k=>q.getAll(k).length<=1) && !(q.has("start") && q.has("t")));
  check(!url.username && !url.password && !url.port && !/[\\\s]/.test(text));
  const youtube=host==="youtube.com" || host==="m.youtube.com";
  const id=host==="youtu.be" ? path.slice(1) :
    youtube && path==="/watch" ? q.get("v") :
    youtube && path.startsWith("/shorts/") ? path.slice(8) :
    (youtube || host==="youtube-nocookie.com") && path.startsWith("/embed/") ? path.slice(7) : "";
  const v={id};
  if (q.has("start") || q.has("t")) v.start=timestamp(q.get("start") ?? q.get("t"));
  if (q.has("end")) v.end=timestamp(q.get("end"));
  return videoFields(v);
}

// Agent shorthand has defaults. Durable records must already be canonical.
export function cleanMove(m,index,agent=false) {
  check(object(m));
  const id=agent && m.id===undefined ? "custom:"+index : m.id;
  check(typeof id==="string");
  const move={id};
  if (!Object.hasOwn(DATA.exercises,id)) {
    check(/^custom:[\w-]{1,80}$/.test(id) && bounded(m.name,80) && m.name.trim());
    move.name=m.name.trim();
    if (m.cue!==undefined) { check(bounded(m.cue,500)); move.cue=m.cue; }
    if (m.bilateral!==undefined) { check(typeof m.bilateral==="boolean"); move.bilateral=m.bilateral; }
  }
  for (const [k,[min,max]] of Object.entries(stretchBounds)) {
    const n=agent && m[k]===undefined ? {hold:30,rest:15,sets:1}[k] : m[k];
    check(Number.isInteger(n) && n>=min && n<=max);
    move[k]=n;
  }
  if (m.youtube!==undefined) {
    check(agent && typeof m.youtube==="string" && m.video===undefined);
    move.video=parseYoutube(m.youtube);
  } else if (m.video!==undefined) {
    check(object(m.video) && (agent || m.video.url===undefined));
    move.video=agent ? parseYoutube(m.video) : videoFields(m.video);
  }
  return move;
}

export function validMove(m) {
  try { cleanMove(m); return true; } catch { return false; }
}

export const routineLimit=32768;
export function parseAgentRoutine(raw) {
  if (typeof raw!=="string") raw=JSON.stringify(raw);
  check(raw && raw.length<=routineLimit && new TextEncoder().encode(raw).length<=routineLimit);
  let r;
  try {
    r=JSON.parse(raw,(k,v)=>{
      check(!["__proto__","prototype","constructor"].includes(k));
      return v;
    });
  } catch { check(false); }
  check(object(r) && (r.schema===undefined || r.schema==="goodstretch.routine.v1") &&
    bounded(r.name,80) && r.name.trim() && Array.isArray(r.moves) && r.moves.length &&
    (r.useYoutubeInAuto===undefined || typeof r.useYoutubeInAuto==="boolean"));
  // Only a human can enable playback on a received routine.
  return {name:r.name.trim(),useYoutubeInAuto:false,moves:r.moves.map((m,i)=>cleanMove(m,i,true))};
}

export function timedMove(m) {
  return {...m,rx:`${m.sets} × ${m.hold}s`+(sides.has(m.id) || m.bilateral ? "/side" : "")};
}

// Auto previews each move, including the first one.
export function stretchSeconds(moves) {
  return moves.reduce((n,m)=>n+15+prescribedSeconds(timedMove(m)),0);
}

const areas = {
  full:"E01 U04 E06 U03 E05 E04 U01 S06 E10 E12 E02 E11",
  desk:"U04 U03 U01 U02 E01 E04",
  back:"E01 E02 E04 U03 E03 E12 E11 E10 E05",
  hips:"E06 E05 S06 E10 E07 S02 E08 S04 E12"
};
export function generateRoutine(area,minutes,{sensitivity,gentleMode,latestAssessment}={}) {
  const budget = minutes*60;
  const avoid = new Set([sensitivity,latestAssessment?.trigger]);
  const pool = areas[area].split(" ").filter(id =>
    !(avoid.has("flexion") && ["E03","E08","S02"].includes(id)) &&
    !(avoid.has("extension") && ["E04","E10","U02"].includes(id)) &&
    !(gentleMode && ["E07","E08","E11","E12","S02","S04","U02"].includes(id)));
  const moves = pool.slice(0,minutes/5*2+2).map(id=>({id,hold:20,rest:gentleMode ? 30 : 15,sets:1}));
  // Share time across the selected moves. Only add full sets that fit,
  // then distribute spare time in five-second increments.
  let left = budget-stretchSeconds(moves);
  for (const [key,step,max] of [["sets",1,gentleMode ? 4 : 5],["hold",5,gentleMode ? 30 : 60],["rest",5,60]]) {
    let changed;
    do {
      changed = false;
      for (const m of moves) {
        if (key==="rest" && m.sets===1) continue;
        if (m[key]>=max) continue;
        const next = {...m,[key]:m[key]+step};
        const cost = stretchSeconds([next])-stretchSeconds([m]);
        if (cost>left) continue;
        m[key]+=step;
        left-=cost;
        changed=true;
      }
    } while (changed);
  }
  return moves;
}
