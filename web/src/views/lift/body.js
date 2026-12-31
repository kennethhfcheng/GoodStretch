import { effects, live } from "../../core/context.js";
import { $, btn, dialog, esc } from "../../core/dom.js";
import { currentLang, metricName, t } from "../../core/i18n.js";
import { bodyHistory, localDay } from "../../core/rules.js";
import { newEvent, record, undoRecords } from "../../core/store.js";
import { deltaPill, liftChart } from "./charts.js";
import { decimal, fixed, lift, options, subTabs } from "./state.js";

export function bodySheet() {
  const validMetric = s => s?.meta && Number.isFinite(s.meta.value);
  const weights = bodyHistory(live.events).filter(validMetric), fats = bodyHistory(live.events,"bodyfat").filter(validMetric);
  const delta = s => s.delta == null ? "" : deltaPill(s.delta,fixed(s.delta)+" "+esc(s.meta.unit || ""));
  const summary = s => s ? `<div class="row spread"><b>${fixed(s.meta.value)} ${esc(s.meta.unit || "")}</b><small>${delta(s)}</small></div>` : "";
  let html = subTabs(lift.bodyTab,"bodyTab");
  if (lift.bodyTab==="TRACK") {
    html += `<small>${esc(t("Today"))} · ${localDay()}</small>`+summary(weights[0])+summary(fats[0])+
      `<label>${esc(t("Bodyweight (kg)"))}<input id="bodyweight" inputmode="decimal"></label>
      <label>${esc(t("Body Fat (%)"))}<input id="bodyfat" inputmode="decimal" placeholder="${esc(t("Optional"))}"></label>`+btn(esc(t("SAVE")),"saveBody","","wide saveSet");
  } else if (lift.bodyTab==="HISTORY") {
    html += [...weights,...fats].sort((a,b)=>Date.parse(b.ts)-Date.parse(a.ts)).map(s =>
      `<div class="metricRow"><small>${esc(new Date(s.ts).toLocaleString(currentLang()==="zh-Hant" ? "zh-Hant" : "en-GB"))} · ${esc(s.ref==="bodyfat" ? t("Body Fat") : t("Bodyweight"))}</small>${summary(s)}</div>`).join("") || `<p>${esc(t("No entries yet"))}</p>`;
  } else {
    const metric = lift.chartMetric==="Body Fat" ? lift.chartMetric : "Bodyweight";
    html += `<label>${esc(t("Metric"))}<select id="bodyMetric">${options(["Bodyweight","Body Fat"],metric,metricName)}</select></label>`+
      liftChart((metric==="Bodyweight" ? weights : fats).reverse().map(s => [s.date,s.meta.value,s.ts]),metric,"bodyRange");
  }
  effects.sheet(t("Bodyweight"),html);
}

export function metricEvents(weight,fat) {
  if (!(Number.isFinite(weight) && weight>0) || fat!=null && !(Number.isFinite(fat) && fat>=0 && fat<=100))
    throw Error(t("Enter a positive weight and body fat from 0 to 100%."));
  const rows = [newEvent("metric","body","bodyweight",{value:weight,unit:"kg"})];
  if (fat!=null) rows.push({...newEvent("metric","body","bodyfat",{value:fat,unit:"%"}),ts:rows[0].ts,date:rows[0].date});
  return rows;
}

export const bodyActions = {
  body() { lift.bodyTab="TRACK"; lift.chartMetric="Bodyweight"; lift.chartRange="all"; bodySheet(); },
  bodyTab(tab) { lift.bodyTab=tab; bodySheet(); },
  bodyRange(span) { lift.chartRange=span; bodySheet(); },
  async saveBody(_,button) {
    const fat = $("#bodyfat").value.trim();
    const rows = metricEvents(decimal($("#bodyweight").value),fat ? decimal(fat) : null);
    button.disabled=true;
    try {
      await record(rows);
      bodySheet();
      effects.toast(t("Measurement saved"),async () => {
        await undoRecords(rows);
        if (dialog.open && $('[data-action="bodyTab"]',dialog)) bodySheet();
      });
    } finally { button.disabled=false; }
  }
};
