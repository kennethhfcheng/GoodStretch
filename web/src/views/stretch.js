import { effects, practice, state } from "../core/context.js";
import { $, btn, dialog, esc, icon } from "../core/dom.js";
import { exName, t } from "../core/i18n.js";
import { uid } from "../core/model.js";
import { canChooseSessions } from "../core/session.js";
import { DATA } from "../core/data.js";
import { context, editPref } from "../core/store.js";
import { generateRoutine, stretchBounds, stretchSeconds, timedMove, validMove } from "../core/stretch-builder.js";
import { sheetActions } from "../ui/sheets.js";
import { findMoves } from "./moves.js";
import { compactRx, todayActions } from "./today.js";

const areas = {full:"Full body",desk:"Neck & shoulders",back:"Back muscles",hips:"Legs & hips"};
const fields = {hold:"Hold (s)",rest:"Rest (s)",sets:"Sets"};
const label = key=>esc(t(key));
const summary = moves=>esc(t("{n} moves · ~{minutes} min",{n:moves.length,minutes:Math.round(stretchSeconds(moves)/60)}));
const title = name=>`<label>${label("Routine name")}<input id="stretchName" maxlength="80" required value="${esc(name)}"></label>`;
let draft, saving;

function generate() {
  const area = $("#area").value, minutes = +$("#minutes").value;
  const moves = generateRoutine(area,minutes,context());
  draft = {moves,name:t(areas[area])+" · "+t("{n} min",{n:minutes})};
  $("#previewStretch").innerHTML = `<p><b>${summary(moves)}</b></p>`+
    moves.map(m=>`<div class="row spread">${esc(exName(m.id))}<small>${compactRx(timedMove(m))}</small></div>`).join("")+
    title(draft.name)+`<div class="row wrap">${btn(label("Start Now"),"startStretch","","primary")+
      btn(label("Save as Routine"),"saveStretch")}</div>`;
}

function choices(term="") {
  $("#stretchChoices").innerHTML = findMoves(term).map(ex=>btn(esc(exName(ex.id))+icon("Plus"),"addStretch",ex.id,"listRow")).join("") ||
    label("No matches");
}

function editor() {
  $("#stretchRows").innerHTML = draft.moves.map((m,i)=>{
    const tool = (key,text,dir,disabled)=>btn(icon(key),"sortStretch",i+":"+dir,"chip",
      `aria-label="${label(text)}" ${disabled ? "disabled" : ""}`);
    return `<fieldset><legend>${i+1}. ${esc(exName(m.id))}</legend>
      <div class="row">${Object.entries(stretchBounds).map(([key,[min,max]])=>
        `<label>${label(fields[key])}<input type="number" inputmode="numeric" data-step="${i}" data-field="${key}" required min="${min}" max="${max}" value="${m[key] ?? ""}"></label>`).join("")}</div>
      <div class="row">${tool("Up","Move Up",-1,!i)+tool("Down","Move Down",1,i===draft.moves.length-1)+tool("Close","Remove",0)}</div></fieldset>`;
  }).join("");
}
document.addEventListener("input",({target:e})=>{
  if (e.id==="findStretch") choices(e.value);
  if (e.dataset.step!=null) draft.moves[e.dataset.step][e.dataset.field]=e.value ? e.valueAsNumber : null;
  if (e.id==="area" || e.id==="minutes") generate();
});

async function persist(routine) {
  if (saving) return;
  saving=true;
  const id=draft.id;
  try {
    await editPref("stretchRoutines",(list=[])=>{
      if (id && !list.some(r=>r.id===id)) throw Object.assign(Error("Routine removed"),{name:"AbortError"});
      return list.filter(r=>r.id!==id).concat(routine || []);
    });
  } finally { saving=false; }
  if (routine && practice.selection==="custom:"+id) {
    practice.selection="custom:"+routine.id;
    practice.completed=null;
    practice.activeSide="L";
    effects.cancelGuidance();
  }
  effects.render();
  sheetActions.sessions();
}

export const stretchActions = {
  buildStretch() {
    effects.sheet(t("Build by Time & Area"),`<div class="two">
      <label>${label("Area")}<select id="area">${Object.entries(areas).map(([id,name])=>`<option value="${id}">${label(name)}</option>`).join("")}</select></label>
      <label>${label("Time")}<select id="minutes">${[5,10,15,20].map(n=>`<option value="${n}">${esc(t("{n} min",{n}))}</option>`).join("")}</select></label></div>
      <div id="previewStretch" aria-live="polite"></div>`);
    generate();
  },
  startStretch() {
    if (!canChooseSessions()) return effects.navigate("Today");
    practice.generated={...draft,id:uid(),name:$("#stretchName")?.value?.trim() || draft.name};
    todayActions.choose("custom:"+practice.generated.id);
  },
  editStretch(id) {
    const r = state.stretchRoutines.find(r=>r.id===id);
    draft = r ? {...r,moves:r.moves.map(m=>({...m}))} : {moves:[],name:""};
    effects.sheet(t("Custom routine"),title(draft.name)+`<div id="stretchRows"></div>
      <div class="row wrap">${btn(label("Save"),"saveStretch","","primary")+
        (r ? btn(label("DELETE"),"deleteStretch","","deleteSet") : "")}</div>
      <label>${label("Find a move")}<input type="search" id="findStretch"></label>
      <div id="stretchChoices" class="pickerList"></div>`);
    editor();
    choices();
  },
  addStretch(id) {
    const ex = DATA.exercises[id];
    draft.moves.push({id,hold:ex.defaultHold>10 ? ex.defaultHold : 30,rest:ex.defaultRest,sets:1});
    editor();
    $("#stretchRows").lastElementChild.scrollIntoView({block:"nearest"});
  },
  sortStretch(value) {
    const [i,dir] = value.split(":").map(Number), moves=draft.moves;
    if (!dir) moves.splice(i,1);
    else [moves[i],moves[i+dir]]=[moves[i+dir],moves[i]];
    editor();
  },
  saveStretch() {
    const invalid = $("input:invalid",dialog);
    if (invalid) return invalid.reportValidity();
    const name = $("#stretchName").value.trim();
    if (!name || !draft.moves.length || !draft.moves.every(validMove)) throw Error(t("Name the routine and add a move."));
    // New prescriptions cannot inherit completion marks from an earlier edit.
    return persist({id:uid(),name,moves:draft.moves});
  },
  deleteStretch(confirm) {
    if (confirm) return persist();
    effects.sheet(t("Delete routine?"),`<p>${esc(draft.name)}</p>`+btn(label("DELETE"),"deleteStretch","yes","deleteSet"));
  }
};
