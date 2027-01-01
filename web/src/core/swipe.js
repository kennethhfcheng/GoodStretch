import { DATA } from "./data.js";
import { prescribedSeconds } from "./prescription.js";
import { flexionSensitive, localDay, recoveryTags, recoveryVariants } from "./rules.js";

const order = "E04 U03 E06 E05 U01 E02 S06 U04 E01 S02 E03 E10 E12 E11 U02 E07 E08 E09 S01 S03 S04 S05".split(" ");
const flow = "U01 U04 S01 S02 S04 S05 S06 E06 E04 E12 E07 E08 E09 S03 U03 U02 E02 E05 E10 E11 E03 E01".split(" ");
const sides = "E05 E06 E07 E08 E09 E11 E12 U03 S01 S02 S03 S06".split(" ");

export function swipeDeck(ctx={}) {
  const date = ctx.date || localDay();
  const tags = recoveryTags((ctx.sets || []).filter(s => !s.date || s.date===date));
  const boost = [];
  if (tags.has("lower")) boost.push("S06","S02","E06","E05","E01","E02");
  if (tags.has("upper")) boost.push("U01","U03","U02","U04");
  const deck = new Set([...boost,...order]);
  if (flexionSensitive(ctx)) deck.delete("E03");
  return [...deck];
}

export function swipeMove(id,motion) {
  const {defaultHold:hold,defaultRest:rest} = DATA.exercises[id];
  const rx = "1 × "+(hold>10 ? hold+"s" : "8 reps")+(sides.includes(id) ? "/side" : "");
  return {id,rx,hold,rest,variant:recoveryVariants[id] ?? motion?.defaultVariant(id)};
}

export const swipeKey = moves => "swipe-"+moves.map(m=>m.id).join("");
export const moveDuration = prescribedSeconds;
export function swipeDuration(moves) {
  return moves.reduce((sum,m) => sum+moveDuration(m),15*Math.max(0,moves.length-1));
}

export function sequence(ids,motion) {
  return flow.filter(id=>ids.includes(id)).map(id=>swipeMove(id,motion));
}

// Keep the first (highest-priority) combination for each reachable duration.
// Snapshot each pass so a single card cannot be counted twice.
export function autoFill(picks,remaining,target) {
  const start = swipeDuration(picks);
  const options = new Map([[start,[]]]);
  let best = start;
  for (const id of remaining) {
    const seconds = moveDuration(swipeMove(id));
    for (const [time,ids] of [...options]) {
      const next = time+seconds+(time ? 15 : 0);
      if (next>target+45 || options.has(next)) continue;
      options.set(next,[...ids,id]);
      if (Math.abs(target-next)<Math.abs(target-best)) best = next;
    }
  }
  return options.get(best);
}

export function picker(ctx) {
  const deck = swipeDeck(ctx), history = [];
  let top;
  const remaining = (focus="") => {
    const cards = deck.filter(id=>id.startsWith(focus) && id!==top);
    if (top?.startsWith(focus)) cards.unshift(top);
    return cards;
  };
  function decide(id,action) {
    const prevIndex = deck.indexOf(id);
    if (prevIndex<0) return;
    if (id===top) top = null;
    history.push({id,action,prevIndex});
    deck.splice(prevIndex,1);
  }
  function undo() {
    const last = history.pop();
    if (last) {
      deck.splice(last.prevIndex,0,last.id);
      top = last.id;
    }
    return last?.id;
  }
  function restore(action,prefix="") {
    // Rebuild indices for later undos when returning earlier decisions.
    const keep = history.filter(h=>h.action!==action || !h.id.startsWith(prefix));
    while (history.length) undo();
    top = null;
    for (const h of keep) decide(h.id,h.action);
  }
  return {remaining,decide,undo,restore,history,
    picks:motion=>sequence(history.filter(h=>h.action==="like").map(h=>h.id),motion)};
}
