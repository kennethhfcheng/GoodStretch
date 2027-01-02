import { backupFilename, checkBackupSize, parseBackup, serializeBackup } from "../core/backup.js";
import { effects, live, navigation, practice, replaceState, state } from "../core/context.js";
import { exportLiftCsvParts, MAX_CSV_BYTES, parseImportCsv } from "../core/csv.js";
import { plateSizes, standardPlates } from "../core/lift-tools.js";
import { DATA } from "../core/data.js";
import { $, btn, copy, dialog, esc, icon } from "../core/dom.js";
import {
  LANGUAGES, SUPPORTED_LANGS, applyLang, currentLang, skiPhaseLabel, t,
  unitLabel
} from "../core/i18n.js";
import { uid, validSafetyAck } from "../core/model.js";
import { liftTags, localDay } from "../core/rules.js";
import { clearReplayRounds } from "../core/session.js";
import { buildLive, editPref, logSets, persist, save, savePrefs } from "../core/store.js";
import { nativeBridge } from "../io/native.js";
import { resolveVoiceGender, voice } from "../io/voice.js";
import { closeSheet } from "../ui/sheets.js";
import { refreshFigure } from "../ui/stage.js";
import { cancelNativeTimers, cancelTimer, cancelTimers, startTimer } from "../ui/timers.js";
import { decimal, liftLibrary, options, units } from "./lift/state.js";

let importing=false, csvExportParts=[];
function importSets(sets,existing) {
  const custom=[], known=new Map(liftLibrary().map(ex=>[ex.exercise,ex]));
  const ts=new Date().toISOString();
  const rows=sets.map((s,i)=>{
    const {exercise,category}=s, timed=s.reps==null && (s.seconds>0 || s.distance!=null);
    if (!known.has(exercise)) {
      const ex={exercise,category,timed,rest:timed ? 0 : 90,tags:liftTags(exercise)};
      known.set(exercise,ex);
      custom.push(ex);
    }
    const ex=known.get(exercise);
    return {...s,id:"csv:"+uid(),ts:s.date+"T00:00:00",order:ts+":"+String(i).padStart(6,"0"),
      category:s.category==="Strength" ? ex.category : category,tags:ex.tags};
  });
  return logSets(rows,{custom},[],existing);
}

function inventory() {
  const counts=state.plateInventory ?? standardPlates;
  return plateSizes.map(kg=>{
    const count=counts[kg] ?? 0;
    return `<label class="plateCard${count===0 ? " isZero" : ""}" data-kg="${kg}"><span class="plateBadge">${kg}</span><span class="plateUnit"> ${esc(unitLabel("kgs"))}</span>
      <input type="number" min="0" max="99" required inputmode="numeric" data-plate="${kg}" value="${count}"></label>`;
  }).join("");
}

function updatePlate(input) {
  input.parentElement?.classList.toggle("isZero",input.valueAsNumber===0);
}
document.addEventListener("input",({target})=>{
  if (target.dataset?.plate) updatePlate(target);
});

function skiOptions() {
  if (!state.sportPacks?.ski) return "";
  return `<label>${esc(t("Ski trip"))}<input id="skiDate" type="date" value="${esc(state.skiDate)}"></label>
    <label>${esc(t("Phase without date"))}<select id="skiPhase">${DATA.skiProgram.phases.map(p =>
      `<option value="${p.id}" ${state.skiPhase === p.id ? "selected" : ""}>${copy(skiPhaseLabel(p))}</option>`).join("")}</select></label>`;
}

function langControl() {
  return `<label>${esc(t("Language"))}<select id="lang">${LANGUAGES.map(l =>
    `<option value="${esc(l.code)}" ${currentLang() === l.code ? "selected" : ""}>${esc(l.label)}</option>`).join("")}</select></label>`;
}

export function safetySheet() {
  const language = [["en","EN"],["zh-Hant","繁中"]].map(([code,label]) =>
    btn(label,"welcomeLang",code,"segBtn",`lang="${code}" aria-pressed="${code===currentLang()}"`)).join("");
  effects.sheet(t("Before you begin"),`<div class="stageModes welcomeLang" role="group" aria-label="${esc(t("Language"))}">${language}</div>
    <p>${esc(t("GoodStretch guides daily mobility routines and tracks workouts. Move at your own pace. Stop if you feel sharpness or pain. This is general fitness guidance, not medical advice. Ask a qualified clinician about any movement you’re unsure of."))}</p>
    <label><input id="understandSafety" type="checkbox"> ${esc(t("I understand and will listen to my body."))}</label>
    ${btn(esc(t("Start stretching")),"setMode","full","primary wide","disabled")}
    ${btn(esc(t("Use tracking only")),"setMode","tracking_only","link wide")}`,"onboarding");
}
let updateUi = {state:"idle",message:"",kind:null,version:null,notes:"",sizeBytes:0,progress:null,releaseUrl:"",info:null};
function formatBytes(n) {
  if (!n || n <= 0) return "";
  return n >= 1048576 ? (n / 1048576).toFixed(1)+" MB" : Math.max(1,Math.round(n / 1024))+" KB";
}

export function compareSemver(a,b) {
  const pa = String(a || "").replace(/^v/i,"").split(".").map(x => parseInt(x,10) || 0);
  const pb = String(b || "").replace(/^v/i,"").split(".").map(x => parseInt(x,10) || 0);
  for (let i = 0; i < Math.max(pa.length,pb.length,3); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

function updateSectionBody() {
  const info = updateUi.info || nativeBridge.updateInfo();
  const busy = ["checking","downloading","verifying"].includes(updateUi.state);
  const version = info?.activeVersion || DATA.appVersion;
  const otaTag = info?.isOtaActive ? t(" · OTA (APK v{version})",{version:info.nativeVersionName || DATA.appVersion}) : "";
  const repo = info?.repo || DATA.updateRepo || "kennethhfcheng/GoodStretch";
  const size = formatBytes(updateUi.sizeBytes);
  const actionBtn = updateUi.state === "available" && nativeBridge.isAndroid()
    ? btn(esc((updateUi.kind === "ota" ? t("Apply update") : t("Download & install APK"))+(size ? " ("+size+")" : "")),
        "installUpdate","","primary")
    : updateUi.state === "available" && /^https:\/\/github\.com\/[a-zA-Z0-9-]+\/[\w.-]+\/releases\/(?:tag\/[\w.-]+|latest)$/.test(updateUi.releaseUrl)
      ? `<a class="btn primary" href="${esc(updateUi.releaseUrl)}" target="_blank" rel="noopener">${esc(t("Open GitHub Release"))}</a>`
      : "";
  const resetBtn = info?.isOtaActive && nativeBridge.isAndroid() ? btn(esc(t("Revert to built-in")),"resetOta") : "";
  return `<small>${esc(t("Installed: v{version}{otaTag} · Source: {repo}",{version,otaTag,repo}))}</small>
    ${updateUi.message ? `<p>${esc(updateUi.message)}</p>` : ""}
    ${updateUi.state === "available" && updateUi.notes ? `<small>${esc(updateUi.notes)}</small>` : ""}
    <div class="row wrap">${btn(esc(busy ? t("Checking…") : t("Check for updates")),"checkUpdate","","",busy ? "disabled" : "")}${actionBtn}${resetBtn}</div>`;
}
window.__goodstretchUpdateEvent = raw => {
  let msg;
  try { msg = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { return; }
  if (!msg || typeof msg !== "object") return;
  if (msg.event === "info") updateUi.info = msg;
  else if (msg.event === "status") {
    updateUi = {
      ...updateUi,
      state:msg.state || "idle",
      message:msg.message || "",
      kind:msg.kind ?? (msg.state === "available" ? updateUi.kind : null),
      version:msg.version ?? updateUi.version,
      notes:msg.notes ?? (msg.state === "available" ? "" : updateUi.notes),
      sizeBytes:msg.sizeBytes ?? (msg.state === "available" ? 0 : updateUi.sizeBytes),
      progress:msg.progress ?? null,
      info:msg.info || updateUi.info
    };
  }
  const box = $("#updateBox");
  if (box) box.innerHTML = updateSectionBody();
  else if (msg.event === "status" && ["error","up_to_date","applied","installer_launched"].includes(msg.state) && msg.message) effects.toast(msg.message);
};
function aboutView(key) {
  const credits = key==="credits";
  const {sources,licenses} = window.GOODSTRETCH_NOTICES;
  const back = btn(icon("ChevronLeft")+esc(t("Settings")),"nav","Settings","link");
  const cards = credits ? `<section><p>${esc(t("GoodStretch animated models from Z-Anatomy by Gauthier Kervyn and contributors, BodyParts3D by Kousaku Okubo / DBCLS, and Blender Studio’s CC0 base meshes. We share our motion clips and posters under CC BY-SA 4.0."))}</p>
    <p>${esc(t("Optional external YouTube exercise references belong to their creators (E3 Rehab, Squat University, [P]rehab, Man Flow Yoga, BSR Physical Therapy, Zack Henderson) — no affiliation or endorsement."))}</p>
    ${btn(esc(t("Sources & Licenses"))+icon("ChevronRight"),"about","sources","listRow")}</section>` :
    sources.map(([heading,paragraphs])=>`<section><h3>${esc(t(heading))}</h3>${paragraphs.map(([text,links])=>
      `<p>${esc(t(text))}</p>${links.map(link=>`<a href="${esc(link)}" rel="noopener" target="_blank">${esc(new URL(link).hostname)} ↗</a>`).join(" ")}`).join("")}</section>`).join("") +
    Object.entries(licenses).map(([name,text])=>`<details><summary>${esc(name)}</summary><pre>${esc(text)}</pre></details>`).join("");
  return `<div class="settings about">${back}<h2>${esc(credits ? t("Credits") : t("Sources & Licenses"))}</h2>${cards}</div>`;
}

export function settingsView() {
  if (navigation.about) return aboutView(navigation.about);
  return `<div class="settings"><section>
    <div class="row spread wrap">${esc(t("Theme"))}
      <div class="stageModes" role="group" aria-label="${esc(t("Theme"))}">
        ${[["light",t("Bright")],["dark",t("Dim")],["auto",t("System")]].map(([value,label])=>
          btn(esc(label),"theme",value,"segBtn",`aria-pressed="${state.theme===value}"`)).join("")}
      </div>
    </div>
    ${langControl()}
    <div class="row spread figureRow">${esc(t("Figure"))}
      <div class="stageModes" role="group" aria-label="${esc(t("Figure"))}">
        ${["Male","Female"].map(label=>btn(esc(t(label)),"figure",label.toLowerCase(),"segBtn",'aria-pressed="'+(state.figure===label.toLowerCase())+'"')).join("")}
      </div>
    </div>
    </section><section>
    <h3>${esc(t("Exercise mode"))}</h3>
    <div class="row spread">${esc(state.safetyAck.mode === "full" ? t("Guided exercise") : t("Tracking only"))}${btn(esc(t("Change mode")),"safety")}</div>
    <label>${esc(t("Back comfort preference"))}<select id="sensitivity">${Object.entries({
      standard:t("Standard"),flexion:t("Avoid deep rounding (flexion)"),extension:t("Avoid deep arching (extension)")
    }).map(([s,label]) => `<option value="${s}" ${s === state.sensitivity ? "selected" : ""}>${esc(label)}</option>`).join("")}</select></label>
    <label class="toggleRow"><input type="checkbox" id="gentle" ${state.gentleMode ? "checked" : ""}> ${esc(t("Gentle days"))}</label>
    <label class="toggleRow"><input type="checkbox" id="voiceGuidance" ${state.voiceGuidance !== false ? "checked" : ""}> ${esc(t("Voice guidance"))}</label>
    <small>${esc(t("Calm spoken breathing cues, countdowns, and next stretches during hands-free sessions."))}</small>
    ${state.voiceGuidance !== false ? `<label>${esc(t("Voice language"))}<select id="voiceLang">${Object.entries({
        auto:t("Match app language"),en:t("English"),yue:t("Cantonese (廣東話)")
      }).map(([v,label]) => `<option value="${v}" ${(state.voiceLang || "auto") === v ? "selected" : ""}>${esc(label)}</option>`).join("")}</select></label>
    <div class="row spread">${esc(t("Voice style"))}
      <div class="stageModes" role="group" aria-label="${esc(t("Voice style"))}">
        ${[["female",t("Female")],["male",t("Male")]].map(([v,label]) =>
          btn(esc(label),"voiceGender",v,"segBtn",`aria-pressed="${resolveVoiceGender(state.voiceGender,state.figure)===v}"`)).join("")}
      </div>
    </div>
    <div class="row">${btn(icon("Volume")+esc(t("Test voice")),"testVoice")}</div>` : ""}
    <label class="toggleRow"><input type="checkbox" id="zenMusic" ${state.zenMusic !== false ? "checked" : ""}> ${esc(t("Calm background music"))}</label>
    <small>${esc(t("Plays a soft ambient zen loop during hands-free sessions."))}</small>
    </section><section><h3>${esc(t("Lift"))}</h3><div class="two"><label>${esc(t("Weight unit"))}<select id="weightUnit">${options(["kgs","lbs"],units(),unitLabel)}</select></label>
    <label>${esc(t("Increment"))}<input inputmode="decimal" id="weightStep" value="${esc(state.weightStep || 2.5)}"></label></div>
    <div class="two"><label>${esc(t("Barbell Weight (kg)"))}<input inputmode="decimal" id="barKg" value="${esc(state.barKg ?? 20)}"></label>
      <label>${esc(t("Warmup Rest (s)"))}<input inputmode="numeric" id="warmupRest" value="${esc(state.warmupRest ?? 30)}"></label></div>
    <details><summary>${esc(t("Plate Inventory"))}</summary><small>${esc(t("Pairs available · 0 disables a plate"))}</small>
      <div class="plateGrid" id="inventory">${inventory()}</div>${btn(esc(t("Reset to standard")),"resetPlates")}</details>
    <label class="toggleRow"><input type="checkbox" id="alarmClock" ${state.alarmClock ? "checked" : ""}> ${esc(t("Alarm-Clock Rest Timer"))}</label>
    <small>${esc(t("Android uses alarm-clock mode when exact alarms are allowed."))}</small>
    </section><section><h3>${esc(t("Sport Packs"))}</h3>
    <label class="toggleRow"><input type="checkbox" id="skiPack" aria-controls="skiOptions" ${state.sportPacks?.ski ? "checked" : ""}> ${esc(t("Ski Prep pack"))}</label>
    <div id="skiOptions">${skiOptions()}</div>
    <label class="toggleRow"><input type="checkbox" id="racketPack" ${state.sportPacks?.racket ? "checked" : ""}> ${esc(t("Racket sports recovery"))}</label>
    </section><section><h3>${esc(t("Backup & Transfer"))}</h3>
    <small>${esc(t("All records stay on this device. Export a backup to save to iCloud Drive, Google Drive, or move to a new phone."))}</small>
    <div class="row wrap">${btn(esc(t("Export backup")),"exportBackup")}${btn(esc(t("Copy JSON")),"copyBackup")}${btn(esc(t("Restore backup")),"openRestore")}</div>
    <div class="row wrap">${btn(esc(t("Export Lift CSV")),"exportBackup","csv")}${btn(esc(t("Import Lift CSV")),"openCsv")}</div>
    </section><section><h3>${esc(t("Updates"))}</h3><div id="updateBox">${updateSectionBody()}</div>
    </section><section>
    ${btn(esc(t("Credits"))+icon("ChevronRight"),"about","credits","listRow")}
    ${btn(esc(t("Sources & Licenses"))+icon("ChevronRight"),"about","sources","listRow")}
    </section></div>`;
}

export function changeSetting(e) {
  const {id,value,checked} = e.target;
  if (e.target.dataset?.plate) {
    const kg=e.target.dataset.plate;
    if (!e.target.checkValidity()) return e.target.reportValidity();
    return editPref("plateInventory",current=>({...(current ?? standardPlates),[kg]:+value}),kg).catch(error=>{
      e.target.value=(state.plateInventory ?? standardPlates)[kg] ?? 0;
      updatePlate(e.target);
      effects.toast(t(error.message));
    });
  }
  if (id==="lang") {
    if (!SUPPORTED_LANGS.includes(value)) return;
    state.lang = value;
    voice.stop();
    voice.unlock();
    savePrefs("lang");
    applyLang();
    effects.render();
    if (dialog.open && $("#understandSafety")) safetySheet();
    return;
  }
  if (id==="understandSafety") {
    $('[data-action="setMode"][data-value="full"]',dialog).disabled = !checked;
    return;
  }
  if (id==="alarmClock") {
    state.alarmClock=checked; savePrefs(id);
    if (state.rest) startTimer("rest",(state.rest.endsAt-Date.now())/1000,state.rest.started).catch(e=>effects.toast(t(e.message)));
    return;
  }
  if (id==="barKg" || id==="warmupRest") {
    const n = decimal(value), bar = id==="barKg";
    if (!value.trim() || !(n>=0 && (bar ? n<=10000 : Number.isInteger(n) && n<=3600))) {
      e.target.value = state[id] ?? (bar ? 20 : 30);
      return effects.toast(bar ? t("Use 0–10000 kg") : t("Use 0–3600 whole seconds"));
    }
    state[id]=n; savePrefs(id); return;
  }
  if (id==="weightStep" || id==="weightUnit") {
    if (id==="weightStep") {
      const n = decimal(value);
      if (!(n>0 && n<=1000 && Number.isFinite(n))) {
        e.target.value = state.weightStep || 2.5;
        return effects.toast(t("Enter a positive increment up to 1000"));
      }
      state[id] = n;
    } else state[id] = value;
    savePrefs(id); effects.render(); return;
  }
  if (id==="skiPack" || id==="racketPack") {
    const ski = id==="skiPack";
    state.sportPacks = {...state.sportPacks,[ski ? "ski" : "racket"]:checked};
    if (ski) $("#skiOptions").innerHTML = skiOptions();
    if (!checked && practice.selection === (ski ? "ski" : "tennis")) practice.selection = practice.completed = null;
    savePrefs("sportPacks");
    effects.render();
    return;
  }
  if (id==="zenMusic") {
    state.zenMusic = checked;
    savePrefs(id);
    effects.render();
    return;
  }
  if (id==="voiceGuidance") {
    state.voiceGuidance = checked;
    if (!checked) voice.stop();
    else voice.unlock();
    savePrefs("voiceGuidance");
    effects.render();
    return;
  }
  if (id==="voiceLang") {
    if (!["auto","en","yue"].includes(value)) return;
    state.voiceLang = value;
    voice.stop();
    voice.unlock();
    savePrefs("voiceLang");
    effects.render();
    return;
  }
  if (!["sensitivity","skiPhase","skiDate","gentle"].includes(id)) return;
  if (id === "gentle") state.gentleMode = checked;
  else state[id] = value;
  practice.selection = practice.completed = null;
  cancelTimer("timer");
  savePrefs(id === "gentle" ? "gentleMode" : id);
  effects.render();
}
document.addEventListener("change",changeSetting);
export const settingsActions = {
  async resetPlates() {
    await editPref("plateInventory",()=>null);
    const grid=$("#inventory");
    if (grid) grid.innerHTML=inventory();
  },
  openCsv() {
    effects.sheet(t("Import Lift CSV"),`<div class="formatStrip">${["GoodStretch","Strong","Hevy","FitNotes"].map(f=>`<span class="formatBadge">${f}</span>`).join("")}</div>
      ${nativeBridge.isAndroid() ? "" : btn(esc(t("Choose .csv file")),"pickCsv","","csvDrop")}
      <label>${esc(t("Paste CSV"))}<textarea id="csvText" class="codeArea" rows="4" spellcheck="false"></textarea></label>
      <label>${esc(t("Default weight unit"))}<select id="csvUnit">${options(["kgs","lbs"],units(),unitLabel)}</select></label>
      ${btn(esc(t("Preview import")),"previewCsv","","wide")}<div id="csvPreview" aria-live="polite"></div>`);
    const box = $("#csvText");
    box.oninput=()=>{ delete box.raw; box.placeholder=""; $("#csvPreview").innerHTML=""; };
    $("#csvUnit").onchange=()=>{ $("#csvPreview").innerHTML=""; };
  },
  pickCsv() {
    const box = $("#csvText"), input = document.createElement("input");
    Object.assign(input,{type:"file",accept:".csv,text/csv"});
    input.onchange=async ()=>{
      const file = input.files[0];
      if (!file) return;
      if (file.size>MAX_CSV_BYTES) return effects.toast(t("CSV exceeds 5 MB"));
      try {
        box.raw=await file.text();
        box.value="";
        box.placeholder=file.name+" · "+Math.ceil(file.size/1024)+" KB";
        if (box.isConnected) settingsActions.previewCsv();
      } catch (e) { effects.toast(t(e.message)); }
    };
    input.click();
  },
  async previewCsv(confirm,button) {
    if (importing) return;
    const box=$("#csvText"), preview=$("#csvPreview");
    let result;
    try { result=parseImportCsv(box.raw ?? box.value,{unit:$("#csvUnit").value,existing:live.sets}); }
    catch (e) { preview.innerHTML=`<p class="alert">${esc(t(e.message))}</p>`; return; }
    const {format,sets,first,last}=result;
    if (!confirm || !sets.length || preview.snapshot!==live.sets) {
      preview.snapshot=live.sets;
      const summary=[[t("Sets to import"),sets.length],[t("Exercise count"),result.exercises],
        [t("Duplicates skipped"),result.duplicates],[t("Invalid rows skipped"),result.invalid]];
      const stats=summary.map(([key,n],i)=>`<div class="csvStat${i===0 && sets.length>0 ? " accent" : ""}"><small>${esc(key)}</small> <b>${n}</b></div>`).join("");
      preview.innerHTML=`<h3>${format}</h3><div class="csvStats">${stats}</div>`+
        (sets.length ? `<p>${first} – ${last}</p><div class="sheetFoot">${btn(esc(t("Confirm import")),"previewCsv","yes","primary")}</div>` : "");
      return;
    }
    importing=button.disabled=true;
    try {
      await importSets(sets,live.sets);
    } catch (error) {
      if (error.name==="AbortError" && $("#csvPreview")===preview) {
        importing=false;
        return settingsActions.previewCsv();
      }
      throw error;
    } finally { importing=button.disabled=false; }
    if ($("#csvPreview")===preview) closeSheet();
    effects.render();
    effects.toast(t("Imported {n} sets",{n:sets.length}));
  },
  about(value) {
    navigation.about = value;
    effects.render();
    window.scrollTo(0,0);
  },
  welcomeLang(value) { changeSetting({target:{id:"lang",value}}); },
  figure(value) {
    if (!["male","female"].includes(value) || state.figure===value) return;
    state.figure=value;
    savePrefs("figure");
    refreshFigure();
    effects.render(); // Also warms the routine for the resolved voice.
  },
  voiceGender(value) {
    if (!["male","female"].includes(value) || state.voiceGender===value) return;
    state.voiceGender = value;
    voice.stop();
    voice.unlock();
    savePrefs("voiceGender");
    effects.render();
  },
  async testVoice() {
    voice.unlock();
    const ok = await voice.play("preview",{force:true});
    if (ok === false && state.voiceGuidance && !document.hidden) effects.toast(t("Voice unavailable on this browser"));
  },
  async checkUpdate() {
    if (nativeBridge.isAndroid()) {
      updateUi = {...updateUi,state:"checking",message:t("Checking GitHub Releases...")};
      if ($("#updateBox")) $("#updateBox").innerHTML = updateSectionBody();
      if (!nativeBridge.checkForUpdates()) effects.toast(t("Updater unavailable on this build"));
      return;
    }
    const repo = DATA.updateRepo || "kennethhfcheng/GoodStretch";
    updateUi = {...updateUi,state:"checking",message:t("Checking GitHub Releases..."),releaseUrl:""};
    if ($("#updateBox")) $("#updateBox").innerHTML = updateSectionBody();
    try {
      await navigator.serviceWorker?.getRegistration?.().then(r => r?.update?.()).catch(() => {});
      const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`,{headers:{Accept:"application/vnd.github+json"}});
      if (res.status === 404) throw Error(t("No published release found yet for {repo}",{repo}));
      if (!res.ok) throw Error(t("GitHub returned HTTP {status}",{status:res.status}));
      const rel = await res.json();
      const latest = String(rel.tag_name || "").replace(/^v/i,"");
      if (latest && compareSemver(latest,DATA.appVersion) > 0) {
        updateUi = {...updateUi,state:"available",version:latest,notes:String(rel.body || "").slice(0,300),
          releaseUrl:String(rel.html_url || `https://github.com/${repo}/releases/latest`),
          message:t("GoodStretch v{version} is available on GitHub",{version:latest})};
      } else {
        updateUi = {...updateUi,state:"up_to_date",version:latest || DATA.appVersion,
          message:t("You are on the latest version (v{version})",{version:DATA.appVersion})};
      }
    } catch (err) {
      updateUi = {...updateUi,state:"error",message:err.message || t("Could not check for updates")};
    }
    if ($("#updateBox")) $("#updateBox").innerHTML = updateSectionBody();
  },
  installUpdate() {
    if (!nativeBridge.isAndroid() || !nativeBridge.installUpdate()) effects.toast(t("Open the Android app to apply updates"));
  },
  resetOta() {
    if (!nativeBridge.isAndroid() || !nativeBridge.resetOta()) effects.toast(t("No OTA bundle active"));
  },
  async exportBackup(kind) {
    const csv = kind==="csv", type=csv ? "text/csv" : "application/json";
    const day = localDay();
    const parts = csv ? exportLiftCsvParts(live.sets) : [checkBackupSize(serializeBackup(state, DATA.appVersion))];
    const files = parts.map((content,i) => ({
      content,
      filename: csv
        ? (parts.length > 1 ? `goodstretch-lift-${day}-part-${i+1}.csv` : `goodstretch-lift-${day}.csv`)
        : backupFilename(day)
    }));
    const message = csv
      ? (parts.length > 1 ? t("CSV exported in {n} parts",{n:parts.length}) : t("CSV exported"))
      : t("Backup exported");
    if (nativeBridge.isAndroid()) {
      if (files.length === 1) {
        if (nativeBridge.shareText(files[0].filename, files[0].content)) effects.toast(message);
        else effects.sheet(t("Sharing failed. Copy the text below."),`<textarea readonly rows="5">${esc(files[0].content)}</textarea>`);
        return;
      }
      csvExportParts = files;
      effects.sheet(t("Export Lift CSV"),`<p>${esc(t("CSV export split into {n} parts to stay within the 5 MB limit.",{n:files.length}))}</p>`+
        files.map((_,i) => btn(esc(t("Share part {i} of {n}",{i:i+1,n:files.length})),"shareCsvPart",i,"wide")).join(""));
      return;
    }
    try {
      if (typeof File === "function" && typeof navigator !== "undefined" && navigator.canShare) {
        const shareFiles = files.map(f => new File([f.content], f.filename, { type }));
        if (navigator.canShare({ files: shareFiles })) {
          await navigator.share({ files: shareFiles, title: files[0].filename });
          effects.toast(message);
          return;
        }
      }
    } catch (err) {
      if (err?.name === "AbortError") return;
    }
    for (const f of files) {
      const url = URL.createObjectURL(new Blob([f.content], { type }));
      const a = document.createElement("a");
      a.href = url;
      a.download = f.filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    effects.toast(message);
  },
  shareCsvPart(index) {
    const part = csvExportParts[Number(index)];
    if (!part) return;
    if (nativeBridge.shareText(part.filename, part.content)) effects.toast(t("CSV exported"));
    else effects.sheet(t("Sharing failed. Copy the text below."),`<textarea readonly rows="5">${esc(part.content)}</textarea>`);
  },
  async copyBackup() {
    const json = checkBackupSize(serializeBackup(state, DATA.appVersion));
    try {
      await navigator.clipboard.writeText(json);
      effects.toast(t("Backup copied"));
    } catch {
      effects.toast(t("Could not copy backup"));
    }
  },
  openRestore() {
    const picker = nativeBridge.isAndroid() ? "" : btn(esc(t("Choose .json file")), "pickBackupFile", "", "wide");
    effects.sheet(t("Restore backup"), `<p>${esc(t("Choose a GoodStretch backup file or paste backup JSON below. This replaces records on this device."))}</p>
      ${picker}
      <label>${esc(t("Paste backup JSON"))}<textarea id="backupJson" rows="5" spellcheck="false" placeholder='{"schema":"goodstretch.backup.v1",...}'></textarea></label>
      <div class="row wrap">${btn(esc(t("Restore data")), "applyRestore", "", "primary")}${btn(esc(t("Close")), "close", "", "ghost")}</div>`);
  },
  async pickBackupFile() {
    const loadText = text => {
      const box = $("#backupJson", dialog);
      if (box) box.value = text;
      effects.toast(t("Backup loaded — tap Restore data to apply"));
    };
    if (typeof window !== "undefined" && typeof window.showOpenFilePicker === "function") {
      try {
        const [handle] = await window.showOpenFilePicker({
          types: [{ description: "JSON", accept: { "application/json": [".json"] } }],
          multiple: false
        });
        loadText(await (await handle.getFile()).text());
      } catch (err) {
        if (err?.name !== "AbortError") effects.toast(t(err.message));
      }
      return;
    }
    const picker = document.createElement("input");
    picker.setAttribute("type", "file");
    picker.accept = ".json,application/json";
    picker.onchange = async () => {
      const file = picker.files?.[0];
      if (!file) return;
      try { loadText(await file.text()); }
      catch (err) { effects.toast(t(err.message)); }
    };
    picker.click();
  },
  async applyRestore() {
    const raw = $("#backupJson", dialog)?.value || "";
    const { state: next, counts } = parseBackup(raw, localDay());
    if (!next.safetyAck && validSafetyAck(state.safetyAck)) next.safetyAck = state.safetyAck;
    const derived=buildLive(next);
    await persist(next, next, true);
    effects.pauseAuto?.();
    cancelNativeTimers(state);
    replaceState(next,derived);
    practice.missing=false;
    clearReplayRounds();
    cancelTimers();
    practice.selection = practice.completed = null;
    closeSheet();
    effects.render();
    effects.toast(t("Backup restored ({events} records, {sets} sets)", counts));
  },
  safety:safetySheet,
  async setMode(mode) {
    if (mode === "full" && !$("#understandSafety")?.checked) return;
    const safetyAck = {version:1,mode,ts:Date.now()};
    if (!validSafetyAck(safetyAck)) return;
    // Onboarding takes the place of the first day's greeting.
    const prefs = {safetyAck,swipeSession:null};
    if (!validSafetyAck(state.safetyAck)) prefs.lastWelcomeDate = localDay();
    await save({prefs});
    Object.assign(state,prefs);
    practice.selection = practice.completed = null;
    cancelTimer("timer");
    effects.navigate("Today");
  }
};
