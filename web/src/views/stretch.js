import { effects, practice, state } from "../core/context.js";
import { $, btn, dialog, esc, icon } from "../core/dom.js";
import { exName, t } from "../core/i18n.js";
import { uid, usesYoutube } from "../core/model.js";
import { canChooseSessions } from "../core/session.js";
import { DATA } from "../core/data.js";
import { context, editPref, save } from "../core/store.js";
import { nativeBridge } from "../io/native.js";
import { cleanMove, generateRoutine, parseAgentRoutine, parseYoutube, routineLimit, stretchBounds, stretchSeconds, timedMove } from "../core/stretch-builder.js";
import { closeSheet, sheetActions, sheetGen } from "../ui/sheets.js";
import { findMoves } from "./moves.js";
import { compactRx, todayActions } from "./today.js";

const areas = {full:"Full body",desk:"Neck & shoulders",back:"Back muscles",hips:"Legs & hips"};
const fields = {hold:"Hold (s)",rest:"Rest (s)",sets:"Sets"};
const label = key=>esc(t(key));
const summary = moves=>esc(t("{n} moves · ~{minutes} min",{n:moves.length,minutes:Math.max(1,Math.round(stretchSeconds(moves)/60))}));
const title = name=>`<label>${label("Routine name")}<input id="stretchName" maxlength="80" required value="${esc(name)}"></label>`;
let draft, saving;
const optIn=(on=false)=>`<label class="toggleRow"><input type="checkbox" id="youtubeAuto" ${on ? "checked" : ""}>${label("Use YouTube video & audio in Auto mode")}</label>`;
const enabled=()=>$("#youtubeAuto")?.checked===true;

function preview(raw,fromLink=false) {
  if (!canChooseSessions()) return effects.navigate("Today");
  draft=parseAgentRoutine(raw);
  if (fromLink) effects.pauseAuto();
  effects.sheet(t("Import Routine Preview"),`<div class="routinePreview"><h3>${esc(draft.name)}</h3>${summary(draft.moves)}
    <ol>${draft.moves.map(m=>{
      const [cls,type]=DATA.exercises[m.id] ? ["motion","3D motion"] : m.video ? ["yt","YouTube"] : ["timer","Timer only"];
      const video=m.video || DATA.exercises[m.id]?.video;
      return `<li><b>${esc(m.name || exName(m.id))}</b> <span class="mediaTag ${cls}">${label(type)}</span><br>${compactRx(timedMove(m))} · ${esc(t("Rest {n}s",{n:m.rest}))}
        ${m.cue ? `<div>${esc(m.cue)}</div>` : ""}
        ${video ? `<small>YouTube · ${esc(video.title || video.id)} ${esc(video.channel)}</small>` : ""}</li>`;
    }).join("")}</ol></div>${optIn()}
    <div class="sheetFoot">${btn(label("Save & Open"),"acceptRoutine","save","primary")+btn(label("Start Now"),"acceptRoutine")}</div>`);
}

export function routineLink() {
  if (!location.hash?.startsWith("#routine=") || dialog.open || !state || !canChooseSessions()) return;
  const token=location.hash.slice(9);
  history.replaceState(history.state,"",location.href.split("#")[0]);
  try {
    if (token.length>Math.ceil(routineLimit*4/3) || !/^[\w-]+$/.test(token)) throw Error();
    const data=atob(token.replaceAll("-","+").replaceAll("_","/"));
    preview(new TextDecoder("utf-8",{fatal:true}).decode(Uint8Array.from(data,c=>c.charCodeAt(0))),true);
  } catch { effects.toast(t("Invalid routine")); }
}

function editedMove(m) {
  const {link="",start="",end="",video,...move}=m;
  if (link.trim()) {
    const parsed=move.video=parseYoutube(link);
    if (parsed.id===video?.id) {
      parsed.title=video.title;
      parsed.channel=video.channel;
    }
    // An explicit URL timestamp wins. Otherwise keep the visible field,
    // including zero, and omit a field the user cleared.
    if (start!=="") parsed.start ??= +start;
    if (end!=="") parsed.end ??= +end;
  }
  return cleanMove(move);
}

function generate() {
  const area = $("#area").value, minutes = +$("#minutes").value;
  const moves = generateRoutine(area,minutes,context());
  draft = {moves,name:t(areas[area])+" · "+t("{n} min",{n:minutes})};
  $("#previewStretch").innerHTML = `<p class="genMeta"><b>${summary(moves)}</b></p>${title(draft.name)}<div class="genList">`+
    moves.map(m=>`<div class="row spread">${esc(exName(m.id))}<small class="genDur">${compactRx(timedMove(m))}</small></div>`).join("")+
    `</div><div class="sheetFoot">${btn(label("Start Now"),"startStretch","","primary")+
      btn(label("Save as Routine"),"saveStretch")}</div>`;
}

function choices(term="") {
  $("#stretchChoices").innerHTML = findMoves(term).map(ex=>btn(esc(exName(ex.id))+icon("Plus"),"addStretch",ex.id,"listRow")).join("") ||
    `<p class="muted">${label("No matches")}</p>`;
}

function editor() {
  $("#stretchRows").innerHTML = draft.moves.map((m,i)=>{
    const tool = (key,text,dir,disabled)=>btn(icon(key),"sortStretch",i+":"+dir,"chip",
      `aria-label="${label(text)}" ${disabled ? "disabled" : ""}`);
    const input=(key,text,value,attrs="")=>`<label>${label(text)}<input data-step="${i}" data-field="${key}" value="${esc(value)}" ${attrs}></label>`;
    const time='type="number" min="0" max="43200" inputmode="numeric"';
    return `<fieldset class="moveEditorCard"><legend class="moveCardHead"><span class="moveIdx">${i+1}</span> ${esc(m.name || (DATA.exercises[m.id] ? exName(m.id) : t("Custom move")))}</legend>
      ${DATA.exercises[m.id] ? "" : input("name","Name",m.name,'required maxlength="80"')+input("cue","Cue",m.cue,'maxlength="500"')+
        `<label class="toggleRow"><input type="checkbox" data-step="${i}" data-field="bilateral" ${m.bilateral ? "checked" : ""}>${label("Bilateral")}</label>`}
      <div class="moveNumGrid">${Object.entries(stretchBounds).map(([key,[min,max]])=>
        `<label>${label(fields[key])}<input type="number" inputmode="numeric" data-step="${i}" data-field="${key}" required min="${min}" max="${max}" value="${m[key] ?? ""}"></label>`).join("")}</div>
      <details class="ytDisclosure" ${m.video || m.link || !DATA.exercises[m.id] ? "open" : ""}><summary>YouTube</summary>
      ${input("link","YouTube URL or ID",m.link,'maxlength="2048"')}
      <div class="row">${input("start","Start (s)",m.start,time)+input("end","End (s)",m.end,time)}</div></details>
      <div class="moveCardTools">${tool("Up","Move Up",-1,!i)+tool("Down","Move Down",1,i===draft.moves.length-1)+tool("Close","Remove",0)}</div></fieldset>`;
  }).join("");
}
document.addEventListener("input",({target:e})=>{
  if (e.id==="findStretch") choices(e.value);
  if (e.dataset.step!=null) {
    const key=e.dataset.field;
    draft.moves[e.dataset.step][key]=key==="bilateral" ? e.checked : Object.hasOwn(stretchBounds,key) ? (e.value ? e.valueAsNumber : null) : e.value;
  }
  if (e.id==="area" || e.id==="minutes") generate();
});

async function persist(routine,launch) {
  if (saving) return;
  saving=true;
  const id=draft.id;
  try {
    await editPref("stretchRoutines",(list=[])=>{
      if (id && !list.some(r=>r.id===id)) throw Object.assign(Error(t("This routine is no longer available.")),{name:"AbortError",routineRemoved:true});
      return list.filter(r=>r.id!==id).concat(routine || []);
    },undefined,launch);
  } catch (error) {
    // commitState has refreshed the durable plan. Reveal it if this preview
    // still owns the sheet, without closing a replacement editor.
    if (launch && !launch.cancelled() && ["SafetyChanged","SafetyAlert"].includes(error.name))
      effects.navigate("Today");
    if (error?.routineRemoved) {
      effects.render();
      if (canChooseSessions()) sheetActions.sessions();
      else closeSheet();
      effects.toast(t("This routine is no longer available."));
      return;
    }
    throw error;
  } finally { saving=false; }
  if (launch) {
    if (launch.cancelled()) return;
    return canChooseSessions() ? todayActions.choose("custom:"+routine.id,null,true) : effects.navigate("Today");
  }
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
  importRoutine() {
    const picker=nativeBridge.isAndroid() ? "" : btn(label("Choose .json file"),"pickRoutine","","csvDrop");
    effects.sheet(t("Import JSON"),`${picker}<label>${label("Paste routine JSON")}<textarea class="codeArea" id="routineJson" maxlength="${routineLimit}" rows="6"></textarea></label>
      <div class="sheetFoot">${btn(label("Preview import"),"previewRoutine","","primary")}</div>`);
  },
  pickRoutine() {
    const input=document.createElement("input"), box=$("#routineJson");
    Object.assign(input,{type:"file",accept:".json,application/json"});
    input.onchange=async ()=>{
      const file=input.files[0];
      if (!file) return;
      try {
        if (file.size>routineLimit) throw Error();
        const text=await file.text();
        if (box.isConnected) preview(text);
      } catch { effects.toast(t("Invalid routine")); }
    };
    input.click();
  },
  previewRoutine() { preview($("#routineJson").value); },
  async acceptRoutine(mode) {
    if (!canChooseSessions()) return effects.navigate("Today");
    const r={...draft,id:uid(),useYoutubeInAuto:enabled()};
    const token = sheetGen;
    const launch = {training:true,guided:"standard",e03:r.moves.some(m=>m.id==="E03"),
      prefs:{swipeSession:null},cancelled:()=>token!==sheetGen};
    if (mode==="save") return persist(r,launch);
    await save(launch);
    if (launch.cancelled() || !canChooseSessions()) return;
    practice.generated=r;
    todayActions.choose("custom:"+r.id,null,true);
  },
  async shareRoutine(id) {
    const saved=state.stretchRoutines.find(r=>r.id===id);
    if (!saved) throw Error(t("This routine is no longer available."));
    const {name,moves}=saved;
    const json=JSON.stringify({schema:"goodstretch.routine.v1",name,moves});
    const bytes=new TextEncoder().encode(json);
    if (bytes.length>routineLimit) throw Error(t("Routine exceeds 32 KB"));
    const android=nativeBridge.isAndroid();
    if (android && nativeBridge.shareText(name+".json",json)) return;
    let text=json;
    if (!android && location.protocol!=="file:" && location.hostname!=="appassets.androidplatform.net") {
      const token=btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
      text=location.origin+location.pathname+"#routine="+token;
    }
    try { await navigator.clipboard.writeText(text); effects.toast(t("Routine copied")); }
    catch { effects.sheet(t("Share / Copy link"),`<textarea readonly rows="6">${esc(text)}</textarea>`); }
  },
  buildStretch() {
    effects.sheet(t("Build by Time & Area"),`<div class="buildControls">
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
    draft = r ? {...r,moves:r.moves.map(m=>({...m,link:m.video?.id ?? "",
      start:String(m.video?.start ?? ""),end:String(m.video?.end ?? "")}))} : {moves:[],name:""};
    effects.sheet(t("Custom routine"),title(draft.name)+optIn(usesYoutube(draft))+`<div id="stretchRows"></div>
      ${btn(label("+ Add custom / YouTube move"),"addStretch","","addMoveBtn")}
      <label>${label("Find a move")}<input type="search" id="findStretch"></label>
      <div id="stretchChoices" class="pickerList" aria-live="polite"></div>
      <div class="sheetFoot">${btn(label("Save"),"saveStretch","","primary")+
        (r ? btn(label("Share / Copy link"),"shareRoutine",id)+btn(label("DELETE"),"deleteStretch","","deleteSet") : "")}</div>`);
    editor();
    choices();
  },
  addStretch(id) {
    const ex = DATA.exercises[id];
    draft.moves.push(ex ? {id,hold:ex.defaultHold>10 ? ex.defaultHold : 30,rest:ex.defaultRest,sets:1} :
      {id:"custom:"+uid(),name:"",hold:30,rest:15,sets:1});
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
    if (!name || !draft.moves.length) throw Error(t("Name the routine and add a move."));
    // New prescriptions cannot inherit completion marks from an earlier edit.
    return persist({id:uid(),name,moves:draft.moves.map(editedMove),useYoutubeInAuto:enabled()});
  },
  deleteStretch(confirm) {
    if (confirm) return persist();
    effects.sheet(t("Delete routine?"),`<p>${esc(draft.name)}</p>`+btn(label("DELETE"),"deleteStretch","yes","deleteSet"));
  }
};
