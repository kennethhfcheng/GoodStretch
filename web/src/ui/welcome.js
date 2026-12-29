import { effects, practice, state } from "../core/context.js";
import { $, btn, dialog, esc, icon, ratingScale } from "../core/dom.js";
import { dateLocale, t } from "../core/i18n.js";
import { validSafetyAck } from "../core/model.js";
import { localDay, planToday, welcomeStats } from "../core/rules.js";
import { context, saveWelcome, withStiffness } from "../core/store.js";
import { closeSheet } from "./sheets.js";

function activity(today) {
  const {strip,active,run,weekly,month} = welcomeStats(state.events,state.sets,today);
  const headline = active===0 ? t("Ready for a fresh week") : active===1 ? t("1 active day in the last 7 days") :
    t("{n} active days in the last 7 days",{n:active});
  const weekday = new Intl.DateTimeFormat(dateLocale(),{weekday:"short",timeZone:"UTC"});
  const dots = strip.map(({date,active},i) =>
    `<li style="--i:${i}"${date===today ? ' aria-current="date"' : ""}>
      <span class="dayDot${active ? " active" : ""}" role="img" aria-label="${esc(active ? t("Active day") : t("No activity"))}">${active ? icon("Check") : ""}</span>
      <time datetime="${date}">${esc(weekday.format(new Date(date)))}</time></li>`).join("");
  const pills = [
    run>0 && t("{n}-day streak",{n:run}),
    weekly>1 && t("{n}-week streak",{n:weekly}),
    month>0 && (month===1 ? t("1 day this month") : t("{n} days this month",{n:month}))
  ].filter(Boolean);
  return `<div class="welcomeBadge" aria-hidden="true">${icon("Trophy")}
      <svg viewBox="0 0 56 56"><circle cx="28" cy="28" r="25" pathLength="100"/></svg></div>
    <b>${esc(headline)}</b><ol class="welcomeDays">${dots}</ol>
    <div class="welcomeStats">${pills.map(s=>`<small>${esc(s)}</small>`).join("")}</div>`;
}

export function showWelcome() {
  const today = localDay();
  if (!validSafetyAck(state.safetyAck) || state.lastWelcomeDate===today ||
      planToday(context())[0].id==="safety") return;
  if (dialog.open && (!$("#dailyWelcome") || $("#dailyWelcome").dataset.date===today)) return;
  effects.sheet(t("Welcome back"),`<div id="dailyWelcome" data-date="${today}">
    ${activity(today)}
    ${ratingScale("morningStiffness",t("How stiff are you today?"),t("Loose"),t("Very stiff"))}
    <div class="welcomeFeedback" role="status"></div>
    ${btn(esc(t("Start today")),"startToday","","primary wide")}
    ${btn(esc(t("Skip for now")),"skipWelcome","","link wide")}
  </div>`,"daily");
}

document.addEventListener("change",e=>{
  if (e.target.name!=="morningStiffness" || !e.target.closest("#dailyWelcome")) return;
  const ctx = context();
  const latestAssessment = withStiffness(ctx.latestAssessment,localDay(),+e.target.value);
  const plan = planToday({...ctx,latestAssessment,limitDecision:null})[0];
  const feedback = $(".welcomeFeedback",dialog);
  feedback.textContent = plan.id==="pause" ? t("Take it easy — guided exercise paused") :
    plan.id==="tracking" ? t("Tracking only") : plan.id==="safety" ? t("Safety alert") :
    plan.caution || plan.gentle ? t("We’ll keep today gentle") : t("Ready for today’s routine");
});

async function finishWelcome(skip) {
  const card = $("#dailyWelcome");
  if (!card || card.hasAttribute("aria-busy")) return;
  if (card.dataset.date!==localDay()) { effects.rollover(); showWelcome(); return; }
  const selected = !skip && $("input:checked",card);
  card.setAttribute("aria-busy","true");
  try {
    await saveWelcome(selected ? +selected.value : null);
  } catch (err) {
    card.removeAttribute("aria-busy");
    if (err.name!=="AbortError") effects.toast(t("Check-in could not be saved"));
    return;
  }
  if (skip) closeSheet();
  else {
    practice.selection = practice.completed = null;
    effects.navigate("Today");
  }
}

export const welcomeActions = {
  startToday:()=>finishWelcome(false),
  skipWelcome:()=>finishWelcome(true)
};
