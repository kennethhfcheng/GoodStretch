import { data, read } from "./_fixtures.mjs";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import assert from "node:assert/strict";
import { planToday } from "../../web/src/core/rules.js";
import * as store from "../../web/src/core/store.js";

const zhHant = JSON.parse(read("web/data/locales/zh-Hant.json"));
export const date = "2026-12-23";
export const lift = exercise => ({exercise,date,id:exercise,weightKg:100,reps:5});
export const plan = (...names) => planToday({date,sets:names.map(lift)});
export const session = ref => ({date,k:"session",src:"recovery",ref,id:ref});
export const alertEvent = {id:"alert",k:"assess",ref:"a",date,meta:{id:"a",date,redFlags:["weakness"]}};

// Compile only once per suite. Each invocation gets a new module graph and browser
// bindings, while retaining Node's prototypes for strict comparisons across tabs.
let run;
function browserFactory() {
  const {outputFiles} = buildSync({
    entryPoints:[fileURLToPath(new URL("./_client.mjs",import.meta.url))],
    bundle:true, format:"iife", globalName:"testClient", write:false
  });
  return new Function("globalThis","document","window","navigator","location","fetch","indexedDB","localStorage","options",`
    "use strict";
    const console={error(){}};
    const {history,matchMedia,BroadcastChannel}=window;
    const FormData=class {constructor(form){return form.data;}};
    ${outputFiles[0].text}
    return testClient.initializeClient(options);
  `);
}

export function client({
  commit = async (state,{editPref}) => editPref?.update(state[editPref.key] || []), fetch, indexedDB, storage, initial = {}, native, port, locks,
  appData = data, motion, locales = {"zh-Hant":zhHant}, doc, win, realSheets = false,
  deferLive = false, protocol = "file:", href, location = href ? new URL(href) : {protocol}
} = {}) {
  const listeners=new Map();
  const document = doc ?? {hidden:true,title:"",documentElement:{dataset:{},lang:"en"},activeElement:{matches:() => true},
    addEventListener(type,fn){
      if(type==="submit") this.submit=fn;
      if(!listeners.has(type)) listeners.set(type,[]);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event){for(const fn of listeners.get(event.type) || []) fn(event);},
    querySelectorAll(){return [];},
    children:[],style:{setProperty(){}},classList:{add(){}},body:{classList:{toggle(){}}},querySelector(s){return s==="#timer" ? null : this;}};

  const window = win ?? {
    GoodStretchAndroid:native, GoodStretchPort:port, StretchMotion:motion,
    GOODSTRETCH_LOCALES:locales, scrollTo(){}, addEventListener(){}
  };
  if (!win) window.top = window;
  const navigator = {locks};
  const browser = {window, navigator, APP_DATA:appData, crypto:globalThis.crypto};
  run ??= browserFactory();
  return run(browser,document,window,navigator,location,fetch,indexedDB,storage,
    {commit,initial,realSheets,deferLive});
}

// Minimal asynchronous IDB adapter for store transactions. Each tab opens its own client.
export function memoryIDB(legacy,onPut) {
  const stores = new Map(["kv","sets","events"].map(name => [name,new Map()]));
  stores.get("kv").set("state",{id:"state",value:legacy});
  function objectStore(name) {
    const map = stores.get(name);
    return {put:row => { map.set(row.id,structuredClone(row)); onPut?.(name,row); },delete:id => map.delete(id),clear:() => map.clear(),
      getAll:() => ({result:structuredClone([...map.values()])}),
      get:id => {
        const request = {result:structuredClone(map.get(id))};
        queueMicrotask(() => request.onsuccess?.());
        return request;
      }};
  }
  return {stores,open(name,version) {
    assert.equal(version,3);
    const request = {result:{objectStoreNames:{contains:key => stores.has(key)},
      deleteObjectStore:key => stores.delete(key),
      createObjectStore:key => stores.set(key,new Map()),
      transaction() {
        const tx = {objectStore,abort(){this.aborted=true;}};
        setImmediate(() => tx.aborted ? tx.onabort() : tx.oncomplete());
        return tx;
      }
    },transaction:{objectStore}};
    queueMicrotask(() => {
      if (!this.upgraded) { this.upgraded=true; request.onupgradeneeded(); }
      request.onsuccess();
    });
    return request;
  }};
}

export async function tabs(options={}) {
  const indexedDB=memoryIDB(store.migrateV2()), storage={getItem:()=>null};
  const db=await client({indexedDB,storage}).openDatabase();
  const a=client({initial:await db.read()}), b=client({initial:await db.read(),...options});
  a.useDb(db);
  b.useDb(await client({indexedDB,storage}).openDatabase());
  return {a,b,db};
}

export function recoveryStorage() {
  const values=new Map();
  return {getItem:k=>values.get(k) ?? null,setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k)};
}
export async function openTab(env) {
  const db=await client(env).openDatabase(), app=client({initial:await db.read()});
  app.useDb(db);
  return {app,db};
}
export async function assertTrainingBlocked(app) {
  assert.equal(planToday(app.context())[0].id,"safety");
  await assert.rejects(app.logSets([lift("Squat")]),{name:"SafetyAlert"});
  await assert.rejects(app.startTimer("timer",30),{name:"SafetyAlert"});
  assert.ok(!app.state.timer);
}
