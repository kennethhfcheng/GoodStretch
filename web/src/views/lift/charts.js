import { effects } from "../../core/context.js";
import { $, btn, esc } from "../../core/dom.js";
import { currentLang, metricName, shortDateLabel, t, unitLabel } from "../../core/i18n.js";
import { calendarX, downsampleSeries, smoothSvgPath } from "../../core/lift-tools.js";
import { brzycki1RM, isWarmup, localDay, offsetDay } from "../../core/rules.js";
import { nativeBridge } from "../../io/native.js";
import { formatTime } from "../../ui/timers.js";
import { displayWeight, distanceKm, groupedDays, lift, options, units } from "./state.js";

export const strengthMetrics = ["Estimated 1RM (Brzycki)","Max Weight","Workout Volume","Max Reps"];
const cardioMetrics = ["Duration","Distance","Calories"];
export function metricValue(rows,metric) {
  const sum = ["Workout Volume","Volume Per Workout","Duration","Distance","Calories"].includes(metric);
  const values = rows.filter(s => !isWarmup(s)).map(s => {
    switch(metric) {
      case "Duration": return s.seconds || null;
      case "Distance": return s.distance ? distanceKm(s) : null;
      case "Calories": return s.calories;
      case "Max Weight": return s.weightKg;
      case "Max Reps": return s.reps;
      case "Workout Volume": case "Volume Per Workout": return s.reps ? s.weightKg*s.reps : null;
      default: return brzycki1RM(s.weightKg,s.reps);
    }
  }).filter(Number.isFinite);
  return values.length ? (sum ? values.reduce((x,y)=>x+y,0) : Math.max(...values)) : null;
}

export function metricLabel(value,metric) {
  if (metric==="Duration") return formatTime(value);
  const suffix = {"Max Reps":t("reps"),Distance:"km",Calories:"kcal",Bodyweight:"kg","Body Fat":"%"}[metric];
  return (suffix ? +value.toFixed(3) : displayWeight(value))+" "+(suffix || unitLabel(units()));
}

export function deltaPill(n,label,invert=false) {
  const dir = invert ? -n : n;
  return `<span class="deltaPill ${dir>0 ? "up" : dir<0 ? "down" : "flat"}">${n>0 ? "+" : ""}${esc(label)}</span>`;
}

function gradientPath(xy,id,base) {
  const d = smoothSvgPath(xy,0,base);
  return `<defs><linearGradient id="${id}" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".28"/>
    <stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
    <path d="${d}V${base}H${xy[0][0]}Z" fill="url(#${id})"/>
    <path d="${d}" stroke="currentColor" stroke-width="2.4" fill="none"/>`;
}

export function liftChart(points,metric,action) {
  const span = {"1m":30,"3m":90,"6m":180,"1y":365}[lift.chartRange];
  const today = localDay(), from = span && offsetDay(today,1-span);
  const rows = points.filter(([d,n]) => Number.isFinite(n) && (!span || d>=from && d<=today))
    .sort(([a,,t],[b,,u])=>a.localeCompare(b) || Date.parse(t)-Date.parse(u));
  const ranges = '<div class="segRange">'+["1m","3m","6m","1y","all"].map(v =>
    btn(esc(t(v)),action,v,"",'aria-pressed="'+(lift.chartRange===v)+'"')).join("")+"</div>";
  if (!rows.length) return ranges+`<p class='muted'>${esc(t("No entries in this period"))}</p>`;
  const sample = downsampleSeries(rows,96), vals = sample.map(p=>p[1]), max = Math.max(...vals), min = Math.min(...vals);
  const label = ([d,v,ts]) => (ts ? new Date(ts).toLocaleString(currentLang()==="zh-Hant" ? "zh-Hant" : "en-GB") : d)+" · "+metricLabel(v,metric);
  const start = from || rows[0][0], end = span ? today : rows.at(-1)[0];
  const coords = sample.map(([d,n]) => [calendarX(d,start,end,64,246),max===min ? 86 : 152-132*(n-min)/(max-min)]);
  // Spread ties within their neighbours' midpoints, including at chart edges.
  for (let i=0,j;i<coords.length;i=j) {
    const x=coords[i][0];
    for (j=i+1;j<coords.length && coords[j][0]===x;j++);
    if (j===i+1) continue;
    const left=Math.max(64,Math.min(x-10,290),i ? (coords[i-1][0]+x)/2 : 64);
    const right=Math.min(310,Math.max(x+10,84),j<coords.length ? (coords[j][0]+x)/2 : 310);
    for (let k=i;k<j;k++) coords[k][0]=left+(right-left)*(k-i)/(j-i-1);
  }
  const delta = vals.at(-1)-vals[0], [x,y] = coords.at(-1);
  return ranges+`<div class="liftChart"><output aria-live="polite">${esc(label(sample.at(-1)))}</output>
    ${rows.length>1 ? deltaPill(delta,(delta<0 ? "-" : "")+metricLabel(Math.abs(delta),metric)) : ""}
    <svg class="scrubSvg" viewBox="0 0 320 174" aria-label="${esc(metricName(metric))}">
    <path d="M64 20H310 M64 86H310 M64 152H310" stroke="var(--line)"/>
    ${[...new Set([max,min])].map((v,i)=>`<text x="58" y="${min===max ? 89 : 23+i*132}" font-size="10" text-anchor="end" fill="var(--muted)">${metricLabel(v,metric).split(" ")[0]}</text>`).join("")}
    ${gradientPath(coords,action+"Fill",164)}
    ${coords.map(([x,y],i)=>`<g role="button" tabindex="0" data-action="point" data-value="${esc(label(sample[i]))}" aria-label="${esc(label(sample[i]))}">
      <circle cx="${x}" cy="${y}" r="10" fill="transparent"/>${coords.length<30 ? `<circle r="2.5" cx="${x}" cy="${y}" fill="currentColor"/>` : ""}</g>`).join("")}
    <line class="scrubLine" x1="${x}" x2="${x}" y1="8" y2="164"/>
    <circle class="scrubHalo" cx="${x}" cy="${y}" r="10"/><circle class="scrubDot" cx="${x}" cy="${y}" r="5"/></svg>
    <div class="row spread"><small>${esc(shortDateLabel(start))}</small><small>${esc(shortDateLabel(end))}</small></div></div>`;
}

function scrub(e) {
  const svg = e.target.closest(".scrubSvg");
  if (!svg) return;
  if (e.type==="pointerdown") svg.setPointerCapture(e.pointerId);
  if (!svg.hasPointerCapture(e.pointerId)) return;
  const x = new DOMPoint(e.clientX,e.clientY).matrixTransform(svg.getScreenCTM().inverse()).x;
  const points = svg.querySelectorAll("g");
  const gap = i => Math.abs(x-points[i].firstElementChild.getAttribute("cx"));
  let i = 0;
  for (let j=1;j<points.length;j++) if (gap(j)<=gap(i)) i=j;
  if (svg.snap!==i) chartActions.point(points[i].dataset.value,points[i]);
}
document.addEventListener("pointerdown",scrub);
document.addEventListener("pointermove",scrub);
export function exerciseGraph(ex,rows) {
  const list = ex.timed ? cardioMetrics : strengthMetrics, metric = list.includes(lift.chartMetric) ? lift.chartMetric : list[0];
  return `<section><label>${esc(t("Metric"))}<select id="chartMetric">${options(list,metric,metricName)}</select></label>`+
    liftChart(groupedDays(rows).map(([d,sets]) => [d,metricValue(sets,metric)]),metric,"range")+"</section>";
}

export const chartActions = {
  range(span) { lift.chartRange=span; effects.render(); },
  point(value,el) {
    const root = el.closest(".liftChart");
    $("output",root).textContent=value;
    const svg = el.ownerSVGElement, dot = el.firstElementChild;
    const index = [...svg.querySelectorAll("g")].indexOf(el);
    if (svg.snap!==index) nativeBridge.haptic("tick");
    svg.snap = index;
    for (const key of ["x1","x2"]) $(".scrubLine",svg).setAttribute(key,dot.getAttribute("cx"));
    for (const circle of svg.querySelectorAll(".scrubHalo,.scrubDot"))
      for (const key of ["cx","cy"]) circle.setAttribute(key,dot.getAttribute(key));
  },
};
