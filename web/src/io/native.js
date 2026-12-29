// Only the app origin receives this AndroidX WebKit message port.
export function createNativeBridge(host) {
  const port = host.GoodStretchPort;
  const expiries = new Map();
  const unavailable = {available:false,notifications:false,exact:false,rest:null,hold:null};
  let updateInfo = null, wakeWanted = false, wakeSentinel = null;
  async function syncWakeLock() {
    const wl = (host.navigator || globalThis.navigator)?.wakeLock;
    if (!wl?.request) return;
    if (!wakeWanted) {
      const s = wakeSentinel; wakeSentinel = null;
      try { await s?.release?.(); } catch {}
      return;
    }
    if (wakeSentinel && !wakeSentinel.released) return;
    try {
      const sentinel = await wl.request("screen");
      if (!wakeWanted) { try { await sentinel?.release?.(); } catch {} return; }
      wakeSentinel = sentinel;
    } catch {}
  }
  host.document?.addEventListener?.("visibilitychange",() => {
    if (!host.document.hidden && wakeWanted) syncWakeLock();
  });
  if (!host.GoodStretchAndroid && port?.postMessage && host.top === host) {
    let status = {...unavailable,available:true};
    port.onmessage = event => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg && msg.type === "update") {
        if (msg.event === "info") updateInfo = msg;
        host.__goodstretchUpdateEvent?.(msg);
        return;
      }
      status = msg;
      const before = status.expiry;
      if (before) {
        expiries.get(before.key)?.(before);
        expiries.delete(before.key);
      }
    };
    const send = (method,...args) => port.postMessage(JSON.stringify({method,args}));
    const api = {
      isAndroidApp:() => true,
      timerStatus:() => { send("timerStatus"); return {...status}; },
      updateInfo:() => { send("updateInfo"); return updateInfo ? {...updateInfo} : null; }
    };
    for (const key of ["scheduleTimer","cancelTimer","haptic","pickFitNotesBackup","shareFile","shareText","setTheme","setKeepScreenOn","confirmAppReady","checkForUpdates","installUpdate","resetOta"])
      api[key] = (...args) => send(key,...args);
    host.GoodStretchAndroid = api;
    host.addEventListener?.("focus",() => send("timerStatus"));
    send("timerStatus");
  }
  function invoke(key,...args) {
    const native = host.GoodStretchAndroid;
    try { return typeof native?.[key] === "function" && native[key](...args) !== false; }
    catch { return false; }
  }
  return {
    isAndroid() { return !!host.GoodStretchAndroid && (typeof host.GoodStretchAndroid.isAndroidApp !== "function" || invoke("isAndroidApp")); },
    haptic(type) {
      const patterns = {tick:8,save:14,pr:[18,50,28],delete:20,done:[10,70,10]};
      if (!Object.hasOwn(patterns,type)) return false;
      if (invoke("haptic",type)) return true;
      try { return !!(host.navigator || globalThis.navigator)?.vibrate?.(patterns[type]); } catch { return false; }
    },
    scheduleTimer(kind,gen,endsAtMs,alarmClock = false) {
      return ["rest","hold"].includes(kind) && Number.isSafeInteger(gen) && gen >= 0 &&
        Number.isSafeInteger(endsAtMs) && endsAtMs > Date.now() &&
        invoke("scheduleTimer",kind,gen,endsAtMs,!!alarmClock);
    },
    cancelTimer(kind,gen,onExpiry) {
      if (!["rest","hold"].includes(kind) || !Number.isSafeInteger(gen) || gen<0) return false;
      if (onExpiry && port?.postMessage) {
        expiries.set(kind+gen,onExpiry);
        if (invoke("cancelTimer",kind,gen,true)) return true;
        expiries.delete(kind+gen);
      }
      const status = onExpiry && this.timerStatus();
      const ok = invoke("cancelTimer",kind,gen);
      onExpiry?.(status);
      return ok;
    },
    timerStatus() {
      try {
        const raw = host.GoodStretchAndroid?.timerStatus?.();
        const value = typeof raw === "string" ? JSON.parse(raw) : raw;
        if (value && typeof value === "object") return value;
      } catch {}
      return {...unavailable};
    },
    pickFitNotesBackup:() => invoke("pickFitNotesBackup"),
    shareFile:(name,mime,content) => invoke("shareFile",name,mime,content),
    shareText:(title,text) => invoke("shareText",title,text),
    setTheme:mode => invoke("setTheme",mode),
    setKeepScreenOn(on) {
      const wanted = !!on;
      if (invoke("setKeepScreenOn",wanted)) return true;
      wakeWanted = wanted;
      syncWakeLock();
      return false;
    },
    confirmAppReady:() => invoke("confirmAppReady"),
    updateInfo() {
      try {
        const raw = host.GoodStretchAndroid?.updateInfo?.();
        const value = typeof raw === "string" ? JSON.parse(raw) : raw;
        if (value && typeof value === "object") return value;
      } catch {}
      return updateInfo ? {...updateInfo} : null;
    },
    checkForUpdates:() => invoke("checkForUpdates"),
    installUpdate:() => invoke("installUpdate"),
    resetOta:() => invoke("resetOta")
  };
}

export const nativeBridge = createNativeBridge(globalThis.window ?? globalThis);
if (typeof window !== "undefined") window.nativeBridge = nativeBridge;
