import { exName } from "./i18n.js";

export const $ = (selector,root = document) => root.querySelector(selector);
export const esc = value => String(value ?? "").replace(/[&<>"']/g,c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
export const copy = value => esc(String(value ?? "").replace(/\b[ESU]\d\d\b/g,id => exName(id)));
export const btn = (label,action,value = "",cls = "",attrs = "") =>
  `<button type="button" class="${cls}" data-action="${action}" data-value="${esc(value)}" ${attrs}>${label}</button>`;
const paths = {
  Today:"M4 5h16v16H4z M8 3v4m8-4v4M4 10h16m-11 5 2 2 4-4",
  Lift:"M2 10v4m3-8v12m3-10v8m0-4h8m0-4v8m3-10v12m3-8v4",
  Progress:"M4 20v-6m6 6V8m6 12V4m5 16V10",
  Moves:"M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z",
  Settings:"M10 2h4l1 3 2 1 3-.5 2 3.5-2 2v2l2 2-2 3.5-3-.5-2 1-1 3h-4l-1-3-2-1-3 .5L2 15l2-2v-2L2 9l2-3.5L7 6l2-1z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0",
  Theme:"M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18M12 3v18",
  Timer:"M9 2h6m-3 0v3m6 2 2-2m-8 4v4l3 2M20 13a8 8 0 1 1-16 0 8 8 0 1 1 16 0",
  Trophy:"M6 3h12v6a6 6 0 0 1-12 0zM6 5H2q0 7 5 7m11-7h4q0 7-5 7m-5 3v6m-5 0h10",
  More:"M12 4h.1v1H12zM12 11.5h.1v1H12zM12 19h.1v1H12z",
  Calendar:"M4 5h16v16H4zM8 3v4m8-4v4M4 10h16",
  Plus:"M12 4v16M4 12h16",Chart:"M3 3v18h18M6 15l5-6 4 3 6-7",
  Body:"M15 5a3 3 0 1 1-6 0 3 3 0 0 1 6 0M4 9l6 2-3 10m13-12-6 2 3 10",
  Back:"M20 12H4m7-7-7 7 7 7",ChevronLeft:"m15 5-7 7 7 7",ChevronRight:"m9 5 7 7-7 7",
  Check:"m4 12 5 5L20 6",Pause:"M8 5v14m8-14v14",Info:"M12 11v6m0-10v.3M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0",
  Flame:"M12 2q7 6 7 12a7 7 0 1 1-14 0q0-4 3-7l1 4q4-4 3-9z",
  Close:"M6 6l12 12M6 18 18 6",Plates:"M2 12h3m0-5v10m4-14v18m6-18v18m4-14v10m0-5h3",
  Bolt:"M14 2 4 14h7l-1 8 10-13h-7z",Up:"M12 20V4m-7 7 7-7 7 7",Down:"M12 4v16m-7-7 7 7 7-7",
  Play:"M7 4v16l13-8z",
  Music:"M9 18V5l12-2v13M9 9l12-2M9 18a3 2.5 0 1 1-6 0 3 2.5 0 1 1 6 0M21 16a3 2.5 0 1 1-6 0 3 2.5 0 1 1 6 0",
  Volume:"M11 5 6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7M19 5a9 9 0 0 1 0 14",
  VolumeOff:"M11 5 6 9H2v6h4l5 4zM23 9l-6 6M17 9l6 6"
};
export const icon = key => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[key]}"/></svg>`;
export const dialog = $("dialog");

export function ratingScale(name,label,low,high,required = false) {
  return `<fieldset><legend>${esc(label)}</legend><div class="scale">${Array.from({length:6},(_,i) =>
    `<label><input type="radio" name="${name}" value="${i}"${required ? " required" : ""}><span>${i}</span></label>`).join("")}</div>
    <div class="scaleEnds"><small>${esc(low)}</small><small>${esc(high)}</small></div></fieldset>`;
}
