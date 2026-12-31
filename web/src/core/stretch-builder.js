import { DATA } from "./data.js";
import { prescribedSeconds } from "./prescription.js";

export const stretchBounds = {hold:[5,300],rest:[0,180],sets:[1,5]};
const sides = new Set("E05 E06 E07 E08 E09 E11 E12 S01 S02 S03 S06 U03".split(" "));

export function validMove(m) {
  return typeof m?.id === "string" && Object.hasOwn(DATA.exercises,m.id) &&
    Object.entries(stretchBounds).every(([key,[min,max]]) =>
      Number.isInteger(m[key]) && m[key]>=min && m[key]<=max);
}

export function timedMove(m) {
  return {...m,rx:`${m.sets} × ${m.hold}s`+(sides.has(m.id) ? "/side" : "")};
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
