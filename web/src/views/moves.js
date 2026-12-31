import { effects } from "../core/context.js";
import { DATA } from "../core/data.js";
import { $, btn, copy, esc } from "../core/dom.js";
import { exField, exName, t, tKey } from "../core/i18n.js";
import { planToday } from "../core/rules.js";
import { matchesExercise } from "../core/search.js";
import { context } from "../core/store.js";
import { instructions } from "../ui/sheets.js";
import { stage } from "../ui/stage.js";
import { categoryPill, pauseCard, safetyCard, trackingCard } from "./today.js";

let moveFilter = "All";
export function findMoves(term,filter="All") {
  return Object.values(DATA.exercises).filter(ex =>
    (filter === "All" || filter === ex.id[0]) &&
    matchesExercise(term,ex.name,ex.shortName,exName(ex.id),ex.category,ex.target,exField(ex,"name"),exField(ex,"category"),exField(ex,"target")));
}
export function moveRows(term = "") {
  return findMoves(term,moveFilter).map(ex => btn(`<span style="min-width:0">${categoryPill(ex)}<b>${copy(exName(ex.id))}</b>
    <small>${copy(exField(ex,"cueShort"))}</small></span>
    <span class="mono">${ex.defaultHold}${tKey("s_unit","s")}</span>`,"detail",ex.id,"listRow moveCard")).join("")
    || `<p>${esc(t("No matches"))}</p>`;
}

export function movesView() {
  const card = planToday(context())[0];
  if (card.id === "safety") return safetyCard(card.storageHold);
  if (card.id === "pause") return pauseCard(true);
  if (card.id === "tracking") return trackingCard();
  if (card.caution) return `<section class="alert">${esc(t("Your check-in limits suggestions to a shorter routine. Stop if you feel pain."))} ${btn(esc(t("View Today")),"nav","Today")}</section>`;
  return `<section><input id="search" type="search" placeholder="${esc(t("Find a move"))}" aria-label="${esc(t("Find a move"))}">
    <div class="row wrap">${[["All",tKey("filter.All","All")],["E",t("Mobility")],["U",t("Desk")],["S",t("Legs & hips")]].map(([k,n]) =>
      btn(esc(n),"filterMoves",k,"chip",`aria-pressed="${moveFilter === k}"`)).join("")}</div>
    <div id="moves" class="moveGrid">${moveRows()}</div></section>`;
}
document.addEventListener("input",e => {
  if (e.target.id === "search") $("#moves").innerHTML = moveRows(e.target.value);
});
export const movesActions = {
  filterMoves(k,b) {
    moveFilter = k;
    b.parentElement.querySelectorAll("button").forEach(el => el.setAttribute("aria-pressed",el === b));
    $("#moves").innerHTML = moveRows($("#search").value);
  },
  detail(id) {
    const ex = DATA.exercises[id];
    effects.sheet(exName(id),stage(id)+`<p>${copy(exField(ex,"cueShort"))}</p>`+instructions(ex));
  }
};
