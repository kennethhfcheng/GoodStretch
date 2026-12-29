import { effects, live, practice, replaceState, state } from "../core/context.js";
import { DATA } from "../core/data.js";
import { $, btn, copy, dialog, esc } from "../core/dom.js";
import {
  LANGUAGES, SUPPORTED_LANGS, applyLang, countLabel, currentLang, skiPhaseLabel, t,
  unitLabel
} from "../core/i18n.js";
import { formatShortDate } from "../core/lift-tools.js";
import { localState, validSafetyAck } from "../core/model.js";
import { liftTags, localDay } from "../core/rules.js";
import { buildLive, persist, record, save, savePrefs } from "../core/store.js";
import { validateBackup } from "../io/backup.js";
import { exportFitNotes, previewFitNotes } from "../io/csv.js";
import { nativeBridge } from "../io/native.js";
import { closeSheet, sheetGen } from "../ui/sheets.js";
import { refreshFigure } from "../ui/stage.js";
import { cancelTimer, startTimer } from "../ui/timers.js";
import { decimal, liftLibrary, options, units } from "./lift/state.js";

function skiOptions() {
  if (!state.sportPacks?.ski) return "";
  return `<label>${esc(t("Ski trip"))}<input id="skiDate" type="date" value="${esc(state.skiDate)}"></label>
    <label>${esc(t("Phase without date"))}<select id="skiPhase">${DATA.skiProgram.phases.map(p =>
      `<option value="${p.id}" ${state.skiPhase === p.id ? "selected" : ""}>${copy(skiPhaseLabel(p))}</option>`).join("")}</select></label>`;
}

function fileOptions() {
  return `${btn(esc(t("Import FitNotes Backup (.fitnotes)")),"pickBackup","","wide")}
    <div class="row wrap">${btn(esc(t("Import FitNotes CSV")),"pickFile","csv")+btn(esc(t("Export FitNotes CSV")),"csv")}</div>
    <small>${t("The default 8-column CSV omits warmup labels and notes. Select “Include warmups &amp; notes” to keep both, or use JSON backup for the full history.")}</small>
    <label><input type="checkbox" id="includeMeta"> ${currentLang() === "en" ? "Include warmups &amp; notes" : esc(t("Include warmups & notes"))}</label>
    <label><input type="checkbox" id="includeMobility"> ${esc(t("Include mobility sessions"))}</label>
    <div class="row wrap">${btn(esc(t("JSON backup")),"backup")+btn(esc(t("Restore JSON")),"pickFile","json")}</div>
    <small>${esc(t("JSON includes private health records. Keep backups secure."))}</small>`;
}

function langControl() {
  return `<label>${esc(t("Language"))}<select id="lang">${LANGUAGES.map(l =>
    `<option value="${esc(l.code)}" ${currentLang() === l.code ? "selected" : ""}>${esc(l.label)}</option>`).join("")}</select></label>`;
}

export function safetySheet() {
  effects.sheet(t("Before you begin"),`${langControl()}<p>${esc(t("GoodStretch provides general fitness education and local activity tracking. It cannot determine whether exercise is safe for you or diagnose or treat an injury. Exercise carries a risk of injury. Stop immediately if you experience pain or new/worsening symptoms, and consult a qualified healthcare professional before exercising with an injury or medical condition."))}</p>
    <label><input id="understandSafety" type="checkbox"> ${esc(t("I understand GoodStretch does not provide medical advice or clearance, and I am responsible for deciding whether to exercise."))}</label>
    <div class="row wrap">${btn(esc(t("Continue")),"setMode","full","primary","disabled")}${btn(esc(t("Use tracking only")),"setMode","tracking_only")}</div>
    <small>${esc(t("Tracking only keeps your log and charts available without guided sessions. Change modes anytime in Settings."))}</small>`,true);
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
  const box = dialog.open && $("#updateBox");
  if (box) box.innerHTML = updateSectionBody();
  else if (msg.event === "status" && ["error","up_to_date","applied","installer_launched"].includes(msg.state) && msg.message) effects.toast(msg.message);
};
export function settingsSheet() {
  if (nativeBridge.isAndroid()) nativeBridge.updateInfo();
  effects.sheet(t("Settings"),`<div class="row spread">${esc(t("Theme"))} ${btn(esc(document.documentElement.dataset.theme === "dark" ? t("Bright") : t("Dark")),"theme")}</div>
    ${langControl()}
    <div class="row spread figureRow">${esc(t("Figure"))}
      <div class="stageModes" role="group" aria-label="${esc(t("Figure"))}">
        ${["Male","Female"].map(label=>btn(esc(t(label)),"figure",label.toLowerCase(),"segBtn",'aria-pressed="'+(state.figure===label.toLowerCase())+'"')).join("")}
      </div>
    </div>
    <small>${esc(t("Offline Male and Female 3D motion and Form stills are included for all movements."))}</small>
    <h3>${esc(t("Exercise mode"))}</h3>
    <div class="row spread">${esc(state.safetyAck.mode === "full" ? t("Guided exercise") : t("Tracking only"))}${btn(esc(t("Change mode")),"safety")}</div>
    <label>${esc(t("Back comfort preference"))}<select id="sensitivity">${Object.entries({
      standard:t("Standard"),flexion:t("Avoid deep rounding (flexion)"),extension:t("Avoid deep arching (extension)")
    }).map(([s,label]) => `<option value="${s}" ${s === state.sensitivity ? "selected" : ""}>${esc(label)}</option>`).join("")}</select></label>
    <label><input type="checkbox" id="gentle" ${state.gentleMode ? "checked" : ""}> ${esc(t("Gentle days"))}</label>
    <h3>${esc(t("Lift"))}</h3><div class="two"><label>${esc(t("Weight unit"))}<select id="weightUnit">${options(["kgs","lbs"],units(),unitLabel)}</select></label>
    <label>${esc(t("Increment"))}<input inputmode="decimal" id="weightStep" value="${esc(state.weightStep || 2.5)}"></label></div>
    <div class="two"><label>${esc(t("Barbell Weight (kg)"))}<input inputmode="decimal" id="barKg" value="${esc(state.barKg ?? 20)}"></label>
      <label>${esc(t("Warmup Rest (s)"))}<input inputmode="numeric" id="warmupRest" value="${esc(state.warmupRest ?? 30)}"></label></div>
    <label><input type="checkbox" id="alarmClock" ${state.alarmClock ? "checked" : ""}> ${esc(t("Alarm-Clock Rest Timer"))}</label>
    <small>${esc(t("Android uses alarm-clock mode when exact alarms are allowed."))}</small>
    <h3>${esc(t("Sport Packs"))}</h3>
    <label><input type="checkbox" id="skiPack" aria-controls="skiOptions" ${state.sportPacks?.ski ? "checked" : ""}> ${esc(t("Ski Prep pack"))}</label>
    <div id="skiOptions">${skiOptions()}</div>
    <label><input type="checkbox" id="racketPack" ${state.sportPacks?.racket ? "checked" : ""}> ${esc(t("Racket sports recovery"))}</label>
    <h3>${esc(t("Updates"))}</h3><div id="updateBox">${updateSectionBody()}</div>
    <h3>${esc(t("Data & Backups"))}</h3>${fileOptions()}
    <h3>${esc(t("Anatomy & Artwork Credits"))}</h3>
    <small><a href="https://github.com/Z-Anatomy/Models-of-human-anatomy" target="_blank" rel="noopener">Z-Anatomy</a> by Gauthier Kervyn and contributors.
    <a href="https://dbarchive.biosciencedbc.jp/en/bodyparts3d/lic.html" target="_blank" rel="noopener">BodyParts3D</a>, © The Database Center for Life Science licensed under CC Attribution 4.0 International.
    Human Base Meshes by Blender Studio and contributors (<a href="https://creativecommons.org/publicdomain/zero/1.0/">CC0</a>).
    Original exercise illustrations are dedicated under CC0 1.0. GoodStretch rigged and animated the models. Motion artwork is shared under <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>.</small>
    <p>${esc(t("For education only. Consult a qualified clinician for medical advice."))}</p>
    <a href="motion/LICENSES.txt" target="_blank" rel="noopener">${esc(t("Sources and licenses"))}</a><p class="muted">GoodStretch v${DATA.appVersion}</p>`);
}

export function changeSetting(e) {
  const {id,value,checked} = e.target;
  if (id==="lang") {
    if (!SUPPORTED_LANGS.includes(value)) return;
    state.lang = value;
    savePrefs("lang");
    applyLang();
    effects.render();
    if (dialog.open) {
      if (!validSafetyAck(state.safetyAck)) safetySheet();
      else settingsSheet();
    }
    return;
  }
  if (id==="understandSafety") {
    $('[data-action="setMode"][data-value="full"]',dialog).disabled = !checked;
    return;
  }
  if (id==="alarmClock") {
    state.alarmClock=checked; savePrefs(id);
    if (state.rest) startTimer("rest",(state.rest.endsAt-Date.now())/1000,state.rest.started).catch(e=>effects.toast(e.message));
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
    if (id==="weightStep" && !(decimal(value)>0 && Number.isFinite(decimal(value)))) {
      e.target.value = state.weightStep || 2.5;
      return effects.toast(t("Enter a positive increment"));
    }
    state[id] = id==="weightStep" ? decimal(value) : value;
    savePrefs(id); effects.render(); return;
  }
  if (id==="skiPack" || id==="racketPack") {
    const ski = id==="skiPack";
    state.sportPacks = {...state.sportPacks,[ski ? "ski" : "racket"]:checked};
    if (ski) $("#skiOptions").innerHTML = skiOptions();
    if (!checked && practice.selection === (ski ? "ski" : "tennis")) practice.selection = null;
    savePrefs("sportPacks");
    effects.render();
    return;
  }
  if (!["sensitivity","skiPhase","skiDate","gentle"].includes(id)) return;
  if (id === "gentle") state.gentleMode = checked;
  else state[id] = value;
  practice.selection = null;
  cancelTimer("timer");
  savePrefs(id === "gentle" ? "gentleMode" : id);
  effects.render();
}
document.addEventListener("change",changeSetting);
export function download(name,content,type) {
  if (nativeBridge.shareFile(name,type,content) || nativeBridge.shareText(name,content)) return;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content],{type}));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href),30000);
}
let pendingImport, importing;
const pendingShares = [];
export function backupJSON() {
  return JSON.stringify({schema:"goodstretch.backup.v3",state:localState(state)});
}

function previewSummary(p) {
  return [countLabel(p.sets.length,"set"),countLabel(p.workouts,"workout"),countLabel(p.duplicates,"duplicate"),countLabel(p.prs,"PR")].join(" · ");
}

export function previewBackup(data) {
  if (!data?.ok) throw Error(data?.warnings?.[0] || t("Cannot read FitNotes backup"));
  // Use the same occurrence and tombstone rules for CSV and SQLite imports.
  const rows = data.sets.map(s=>{
    let {distance,distanceUnit,seconds} = s;
    if (["yd","yards"].includes(distanceUnit)) { distance*=.9144; distanceUnit="m"; }
    if (distanceUnit==="miles") distanceUnit="mi";
    return {...s,distance,distanceUnit,seconds:Math.round(seconds || 0)};
  });
  const preview = previewFitNotes(exportFitNotes(rows,[],true),live.sets,state.events);
  const known = new Set(liftLibrary().map(ex=>ex.exercise));
  const timedNames = new Set(rows.filter(s=>!s.reps).map(s=>s.exercise));
  const custom = [];
  for (const ex of data.exercises) {
    const exercise = ex.exercise || ex.name;
    if (!exercise?.trim() || known.has(exercise)) continue;
    known.add(exercise);
    const timed = timedNames.has(exercise) || ex.category==="Cardio";
    custom.push({exercise,category:ex.category,timed,rest:timed ? 0 : 90,tags:liftTags(exercise)});
  }
  const metrics = [], ids = new Set(state.events.map(e=>e.id)), counts = new Map();
  for (const {date,ref,value,unit} of data.metrics) {
    const weight = ref==="bodyweight";
    if (!formatShortDate(date) || date.length!==10 || !Number.isFinite(value) ||
        !(weight ? value>0 && unit==="kg" : ref==="bodyfat" && value>=0 && value<=100 && unit==="%")) throw Error(t("Invalid body measurement"));
    const key = ["fit:metric",date,ref,value].join(":");
    counts.set(key,(counts.get(key) || 0)+1);
    const id = key+":"+counts.get(key);
    if (!ids.has(id)) metrics.push({id,k:"metric",src:"body",date,ts:date+"T00:00:00",ref,meta:{value,unit}});
  }
  return {...preview,metrics,custom};
}
window.__goodstretchReceiveFitNotesBackup = payload => {
  try {
    const data = typeof payload==="string" ? JSON.parse(payload) : payload;
    const p = pendingImport = previewBackup(data);
    effects.sheet(t("FitNotes backup preview"),`<p>${esc(previewSummary(p))}</p><p>${esc(t("{custom} new exercises · {metrics} measurements · {invalid} invalid sets",{custom:p.custom.length,metrics:p.metrics.length,invalid:p.invalid}))}</p>
      ${data.warnings.map(w=>"<p>"+esc(w)+"</p>").join("")}${p.sets.length || p.metrics.length || p.custom.length ?
      btn(esc(t("Import backup")),"commitImport","","primary") : btn(esc(t("Close")),"close")}`);
  } catch (err) { pendingImport=null; effects.toast(err.message); }
};
export function previewCSV(text) {
  pendingImport = previewFitNotes(text,live.sets,state.events);
  const p = pendingImport;
  effects.sheet(t("FitNotes preview"),`<p>${esc(previewSummary(p))}</p><p>${esc(t("{n} invalid rows skipped",{n:p.invalid}))}</p>`+
    (p.truncated ? `<p>${esc(t("{label} shortened to 2,000 characters.",{label:countLabel(p.truncated,"note")}))}</p>` : "")+
    (p.sets.length ? btn(esc(t("Import sets")),"commitImport","","primary") : btn(esc(t("Close")),"close")));
}

export function openNextShare() {
  if (!live || !validSafetyAck(state.safetyAck) || dialog.open || !pendingShares.length) return;
  const text = pendingShares.shift();
  try {
    previewCSV(text);
  } catch (err) { effects.toast(err.message); openNextShare(); }
}
// WebView may deliver ACTION_SEND before database open or while another preview sheet is open.
window.__goodstretchReceiveSharedText = text => {
  if (typeof text !== "string" || !text.trim()) return;
  pendingShares.push(text);
  openNextShare();
};
document.querySelector("#file").addEventListener("change",async e => {
  const file = e.target.files[0];
  if (!file) return;
  e.target.value = "";
  try {
    const text = await file.text();
    if (e.target.accept === ".csv") {
      previewCSV(text);
    } else {
      const data = JSON.parse(text);
      const s = validateBackup(data);
      pendingImport = s;
      effects.sheet(t("Replace local history?"),`<p>${esc(t("{sets} sets · {events} events",{sets:s.sets.length,events:s.events.length}))}</p>
        <p>${esc(t("This replaces local history and preferences. Your current exercise mode stays in effect."))}</p>`+btn(esc(t("Restore backup")),"restore","","primary"));
    }
  } catch (err) { effects.toast(err.message); }
});
export const settingsActions = {
  figure(value) {
    if (!["male","female"].includes(value) || state.figure===value) return;
    state.figure=value;
    savePrefs("figure");
    refreshFigure();
  },
  async checkUpdate() {
    if (nativeBridge.isAndroid()) {
      updateUi = {...updateUi,state:"checking",message:t("Checking GitHub Releases...")};
      if (dialog.open && $("#updateBox")) $("#updateBox").innerHTML = updateSectionBody();
      if (!nativeBridge.checkForUpdates()) effects.toast(t("Updater unavailable on this build"));
      return;
    }
    const repo = DATA.updateRepo || "kennethhfcheng/GoodStretch";
    updateUi = {...updateUi,state:"checking",message:t("Checking GitHub Releases..."),releaseUrl:""};
    if (dialog.open && $("#updateBox")) $("#updateBox").innerHTML = updateSectionBody();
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
    if (dialog.open && $("#updateBox")) $("#updateBox").innerHTML = updateSectionBody();
  },
  installUpdate() {
    if (!nativeBridge.isAndroid() || !nativeBridge.installUpdate()) effects.toast(t("Open the Android app to apply updates"));
  },
  resetOta() {
    if (!nativeBridge.isAndroid() || !nativeBridge.resetOta()) effects.toast(t("No OTA bundle active"));
  },
  files() { effects.sheet(t("Data & Backups"),fileOptions()); },
  safety:safetySheet,
  async setMode(mode) {
    if (mode === "full" && !$("#understandSafety")?.checked) return;
    const safetyAck = {version:1,mode,ts:Date.now()};
    if (!validSafetyAck(safetyAck)) return;
    await save({prefs:{safetyAck}});
    state.safetyAck = safetyAck;
    practice.selection = null;
    cancelTimer("timer");
    effects.navigate("Today");
  },
  pickBackup() {
    if (!nativeBridge.pickFitNotesBackup()) effects.toast(t("Open the Android app to import .fitnotes, or import CSV here."));
  },
  pickFile(type) { $("#file").accept = "."+type; $("#file").click(); },
  csv() {
    const sessions = $("#includeMobility").checked ? live.events.filter(e => e.k === "session") : [];
    download("fitnotes.csv",exportFitNotes(live.sets,sessions,$("#includeMeta").checked),"text/csv;charset=utf-8");
  },
  backup() { download("goodstretch-"+localDay()+".json",backupJSON(),"application/json"); },
  async commitImport() {
    if (importing || !pendingImport) return;
    importing = true;
    const p = pendingImport, g = sheetGen;
    try {
      const ids = new Set([...state.sets,...state.events].map(s=>s.id));
      const rows = p.sets.filter(s=>!ids.has(s.id));
      const events = rows.map(s=>({id:"log:"+s.id,k:"set",src:"lift",ref:s.id,date:s.date,ts:s.ts,meta:{}}));
      const prefs = p.custom ? {custom:state.custom.concat(p.custom)} : {};
      await record(events.concat((p.metrics || []).filter(e=>!ids.has(e.id))),rows,prefs);
      if (pendingImport === p) pendingImport = null;
      practice.selection = null;
      closeSheet(g); effects.render(); effects.toast(t("{label} imported",{label:countLabel(rows.length,"set")}));
    } finally { importing=false; }
  },
  async restore() {
    const next = validateBackup({schema:"goodstretch.backup.v3",state:structuredClone(pendingImport)});
    delete next.replacedGen;
    delete next.restoreId;
    delete next.replacedAt;
    delete next.fallbackDirty;
    next.restoreGen = state.restoreGen+1;
    next.safetyAck = state.safetyAck;
    next.timer = next.rest = next.workoutClock = null;
    next.timerGen = state.timerGen || {};
    const rebuilt = buildLive(next);
    await persist(next,next,true);
    nativeBridge.cancelTimer("rest",0);
    nativeBridge.cancelTimer("hold",0);
    replaceState(next,rebuilt);
    pendingImport = null;
    practice.selection = null;
    applyLang();
    effects.rollover();
    effects.navigate("Today");
    effects.toast(t("Backup restored"));
  }
};

export function setPendingImport(value) { pendingImport = value; }
