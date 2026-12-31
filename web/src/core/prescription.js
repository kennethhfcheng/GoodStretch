import { t } from "./i18n.js";

// Use the low end of rep ranges and the scheduled hold within timed ranges.
export function prescription({rx="",hold=0,rest=0,sets:customSets}) {
  const m = rx.match(/^(\d+)(?: sets?)?\s*[×x]\s*(\d+)(?:[–-](\d+))?(s\b)?/i);
  const sets = Number(m?.[1]) || 1;
  const bilateral = /\/side\b/i.test(rx);
  const reps = m && !m[4] ? Number(m[2]) : 0;
  const holdSec = reps ? 0 : Number(m?.[3] && hold || m?.[2] || hold || 20);
  const restSec = sets===1 ? 0 : customSets ? rest : Number(rest) || 20;
  const lower = Number(rx.match(/(\d+)s (?:slow )?(?:eccentric|lower)/i)?.[1]) || 0;
  const pause = Number(rx.match(/(\d+)s (?:\w+ )?(?:pause|squeeze|hold|exhale|stick)/i)?.[1]) || 0;
  const tempo = lower ? Math.max(4,lower+pause+1) : Math.max(4,(pause || hold)+2);
  const last = Number(rx.match(/last rep (\d+)s/)?.[1]) || 0;
  const activeSec = holdSec || reps*tempo + Math.max(0,last-pause);
  const amount = reps ? t("{n} reps",{n:reps}) : t("{n} seconds",{n:holdSec});
  const summaryText = t(sets===1 ? "1 set of {amount}" : "{n} sets of {amount}",{amount,n:sets}) +
    (bilateral ? t(" per side") : "");
  return {sets,reps,holdSec,bilateral,restSec,summaryText,activeSec};
}

export function prescribedSeconds(move) {
  const p = prescription(move);
  return p.sets*(p.bilateral ? p.activeSec*2+7 : p.activeSec)+(p.sets-1)*p.restSec;
}
