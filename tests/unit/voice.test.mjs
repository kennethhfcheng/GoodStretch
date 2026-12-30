import test from "node:test";
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import vm from "node:vm";
import { data, read } from "./_fixtures.mjs";
import { prescription } from "../../web/src/core/prescription.js";
import { client } from "./_harness.mjs";
import { createAudio } from "../../web/src/io/audio.js";
import { parseBackup, serializeBackup } from "../../web/src/core/backup.js";
import { localState } from "../../web/src/core/model.js";
import {
  autoCountdownCueKey, autoMoveCueKeys, createVoiceCoach, guideBreath, pickCalmVoice, restCueKey, setCueKeys,
  resolveVoiceGender, resolveVoiceLang, voicePhrase
} from "../../web/src/io/voice.js";

function mockSpeechHost(voices) {
  const spoken = [];
  let cancels = 0;
  class MockUtterance {
    constructor(text) {
      this.text = text;
      this.lang = "";
      this.rate = 1;
      this.pitch = 1;
      this.volume = 1;
      this.voice = null;
    }
  }
  return {
    spoken,
    get cancels() { return cancels; },
    host: {
      SpeechSynthesisUtterance: MockUtterance,
      speechSynthesis: {
        getVoices: () => voices || [
          { lang: "en-US", name: "Samantha (Enhanced)", localService: true },
          { lang: "en-GB", name: "Daniel", localService: true },
          { lang: "zh-HK", name: "Sinji", localService: true },
          { lang: "zh-HK", name: "WanLung", localService: true }
        ],
        cancel: () => { cancels++; },
        speak: u => { spoken.push(u); }
      }
    }
  };
}

test("cue plans cover exercise intros, milestones, rests, sets and sides", () => {
  const ready = cursor => autoMoveCueKeys({phase:"ready", moveId:"E04", cursor, total:8});
  assert.deepEqual(ready(1), ["move_E04"]);
  assert.deepEqual(ready(4), ["halfway_routine","move_E04"]);
  assert.deepEqual(ready(5), ["left_3","move_E04"]);
  assert.deepEqual(ready(6), ["left_2","move_E04"]);
  assert.deepEqual(ready(7), ["last_stretch","move_E04"]);
  assert.deepEqual(autoMoveCueKeys({phase:"active",moveId:"E05",bilateral:true}), ["move_E05","begin_left"]);
  assert.deepEqual([15,20,30,45].map(restCueKey), ["rest_15","rest_20","rest_30","rest_generic"]);
  assert.deepEqual(setCueKeys(2,2,true), ["set_2_2","begin_left"]);
  assert.deepEqual(setCueKeys(2,3), ["set_2_3"]);
  assert.deepEqual(setCueKeys(3,3), ["set_3_3"]);
  assert.equal(voicePhrase("inhale","yue"), "慢慢吸氣。");
  assert.equal(voicePhrase("move_E04","en"), "Cat, cow.");
  assert.equal(voicePhrase("move_S06","yue"), "腳踝滑動。");
  assert.equal(voicePhrase("move_E09","en"), "Seated Leg Lift.");
  assert.equal(voicePhrase("move_E09","yue"), "直坐抬腿。");
  const marks = new Set();
  const tick = (remaining, phase="active") => autoCountdownCueKey({phase, seconds:40, remaining, spokenMarks:marks});
  assert.equal(tick(10, "ready"), null);
  assert.equal(tick(20), "halfway");
  assert.equal(tick(20), null);
  assert.equal(tick(10), "left_10s");
  assert.equal(tick(10), null);
});

test("pickCalmVoice selects Male/Female voices for English and Cantonese with calm pacing", () => {
  const voices = [
    { lang: "en-US", name: "Samantha (Enhanced)", localService: true },
    { lang: "en-GB", name: "Daniel", localService: true },
    { lang: "zh-HK", name: "Sinji", localService: true },
    { lang: "zh-HK", name: "WanLung", localService: true }
  ];
  assert.equal(pickCalmVoice(voices, "en", "female").voice.name, "Samantha (Enhanced)");
  assert.equal(pickCalmVoice(voices, "en", "male").voice.name, "Daniel");
  assert.equal(pickCalmVoice(voices, "yue", "female").voice.name, "Sinji");
  assert.equal(pickCalmVoice(voices, "yue", "male").voice.name, "WanLung");

  assert.equal(resolveVoiceLang("auto", "en"), "en");
  assert.equal(resolveVoiceLang("auto", "zh-Hant"), "yue");
  assert.equal(resolveVoiceLang("yue", "en"), "yue");
  assert.equal(resolveVoiceGender("male", "female"), "male");
  assert.equal(resolveVoiceGender("female", "male"), "female");
});

function studio() {
  const mock = mockSpeechHost(), requests = [], sources = [], gains = [];
  const pack = {file:"voice-en-f.mp3",bytes:10,duration:24,playbackRate:.8,cues:{
    halfway_routine:{start:1,end:3},move_E04:{start:4,end:5},preview:{start:6,end:8},
    inhale:{start:9,end:10},left_10s:{start:11,end:12},complete:{start:13,end:16},
    halfway:{start:16,end:19},switch_sides:{start:20,end:21.92}
  }};
  const music = {file:"zen-loop.mp3",bytes:10,duration:48,loopStart:1,loopEnd:46};
  const ctx = {
    currentTime:5, state:"suspended", resume(){ this.state = "running"; },
    decodeAudioData:async bytes => ({bytes,duration:bytes.duration}),
    createBufferSource() {
      const node = {connect:dest=>dest, playbackRate:{value:1},
        start(...args){ this.startArgs=args; }, stop(at){ this.stopped=at ?? true; }};
      sources.push(node);
      return node;
    },
    createGain() {
      const gain = {value:1,ramps:[],targets:[],cancelAndHoldAtTime(){},
        setValueAtTime(value){ this.value=value; },
        setTargetAtTime(...args){ this.targets.push(args); },
        exponentialRampToValueAtTime(...args){ this.decay=args; },
        linearRampToValueAtTime(...args){ this.ramps.push(args); }};
      gains.push(gain);
      return {gain, connect:dest=>dest};
    }
  };
  mock.host.AudioContext = class { constructor() { return ctx; } };
  mock.host.fetch = async file => {
    requests.push(file);
    return {ok:true, json:async () => ({voices:{"en-f":pack},music}), arrayBuffer:async () => ({byteLength:10,duration:file.endsWith(music.file)?48:24})};
  };
  const engine = createAudio(mock.host);
  const coach = createVoiceCoach(mock.host, () => ({enabled:true,gender:"female",lang:"en"}), engine);
  return {...mock,engine,coach,requests,sources,gains,ctx};
}

test("sprite scheduling uses the shared context, rate-adjusted 460ms gaps and cancels every slice", async () => {
  const {coach,ctx,requests,sources,spoken,gains} = studio();
  assert.equal(coach.cueDuration("inhale"),2.5);
  await coach.unlock();
  assert.equal(ctx.state,"running");
  assert.equal(coach.cueDuration("inhale"),1.25);
  assert.equal(await coach.play(["halfway_routine","move_E04"],{now:1000}), true);
  assert.deepEqual(sources.map(s=>s.startArgs), [[5,1,2],[7.96,4,1]]);
  assert.equal(sources[1].playbackRate.value,.8);
  assert.equal(await coach.play("inhale",{now:5000}),false); // still speaking
  coach.stop();
  assert.deepEqual(gains[0].ramps,[[0,5.02]]);
  assert.ok(sources.every(s=>s.stopped===5.02));
  await coach.play("left_10s",{now:6000,delay:.35});
  assert.equal(sources.at(-1).startArgs[0],5.35);
  sources.at(-1).onended();
  assert.equal(await coach.play("inhale",{now:9399}),false);
  assert.equal(await coach.play("inhale",{now:9400}),true);
  assert.deepEqual(requests,["audio/manifest.json","audio/voice-en-f.mp3"]);
  assert.equal(spoken.length,0);
});

test("late decodes cannot restart a stopped cue or paused music", async () => {
  const {engine,coach,sources,spoken} = studio();
  coach.unlock();
  const cue = coach.play("preview"), loop = engine.setMusic(true);
  coach.stop();
  await engine.setMusic(false);
  await Promise.all([cue,loop]);
  assert.deepEqual(sources,[]);
  assert.deepEqual(spoken,[]);
});

test("music fades independently of ducking and resumes from a fresh looping source", async () => {
  const {engine,coach,sources,gains} = studio();
  await coach.unlock();
  await engine.setMusic(true);
  await engine.setMusic(true);
  assert.equal(sources.length,1);
  const loop=sources[0];
  assert.deepEqual([loop.loop,loop.loopStart,loop.loopEnd,...loop.startArgs],[true,1,46,5,1]);
  assert.deepEqual(gains[0].ramps,[[1,6.2]]);
  await coach.play("preview");
  assert.equal(gains[1].value,.54);
  assert.deepEqual(gains[1].targets,[[.28,5,.14]]);
  sources[1].onended();
  assert.ok(!gains[1].targets.some(([target])=>target===.54));
  await engine.setMusic(false);
  assert.deepEqual(gains[0].ramps.at(-1),[0,5.5]);
  assert.equal(loop.stopped,5.5);
  await engine.setMusic(true);
  assert.equal(sources[2].loop,true);
});

test("D-major bowl layers use staggered attacks and progressively shorter upper rings", () => {
  const {host,ctx,gains}=studio(), tones=[];
  ctx.createOscillator=()=>{
    const osc={frequency:{},connect:dest=>dest,start(at){this.at=at;},stop(at){this.end=at;}};
    tones.push(osc);
    return osc;
  };
  const app=client({win:{...host,addEventListener(){},scrollTo(){}}});
  app.audio.unlock();
  app.playChime();
  app.playChime(true);
  app.playPrChime();
  const roots=tones.filter((_,i)=>i%3===0);
  assert.deepEqual(roots.map(o=>o.frequency.value),[587.33,587.33,880,587.33,739.99,880]);
  assert.deepEqual(roots.map(o=>o.at),[5,5,5.2,5,5.11,5.22]);
  for (const [i,ratio,level,decay] of [[0,1,1,1.1],[1,2.003,.2,.72],[2,2.756,.045,.48]]) {
    assert.equal(tones[i].frequency.value,587.33*ratio);
    assert.equal(gains[i].value,.0001);
    assert.deepEqual(gains[i].ramps,[[.085*level,5.020]]);
    assert.deepEqual(gains[i].decay,[.00001,5.020+decay]);
    assert.equal(tones[i].end,5.020+decay);
  }
});

test("the 400 ms duck hold absorbs short gaps and releases only after the final cue", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const {engine,coach,gains,sources,ctx}=studio();
  await coach.unlock();
  await engine.setMusic(true);
  await coach.play("preview");
  sources.at(-1).onended();
  t.mock.timers.tick(399);
  ctx.currentTime=5.399;
  await coach.play("left_10s");
  t.mock.timers.tick(600);
  assert.deepEqual(gains[1].targets,[[.28,5,.14],[.28,5.399,.14]]);
  sources.at(-1).onended();
  t.mock.timers.tick(399);
  assert.equal(gains[1].targets.length,2);
  ctx.currentTime=6.399;
  t.mock.timers.tick(1);
  assert.deepEqual(gains[1].targets.at(-1),[.54,6.399,.55]);
});

test("Auto keeps music through completion and fades for 2.2 s only after the last sample", async () => {
  const {host,sources,gains,ctx}=studio();
  const app=client({win:{...host,addEventListener(){},scrollTo(){}},
    initial:{voiceGender:"female",voiceLang:"en",voiceGuidance:true,zenMusic:true}});
  app.document.hidden=false;
  app.audio.unlock();
  await app.audio.setMusic(true);
  await app.audio.pack("en-f");
  app.playCompletion();
  app.syncAuto(); // render after celebrate(), while the final line is pending
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(sources[1].startArgs,[5.5,13,3]);
  assert.equal(sources[0].stopped,undefined);
  assert.deepEqual(gains[0].ramps,[[1,6.2]]);
  ctx.currentTime=9.25;
  sources[1].onended();
  assert.deepEqual(gains[0].ramps.at(-1),[0,11.45]);
  assert.equal(sources[0].stopped,11.45);
});

test("Auto and manual breath clocks leave 350 ms before every shipped milestone and hold end", async () => {
  const durations=new Set([25,30]);
  function collect(value) {
    if (!value || typeof value!=="object") return;
    if (value.rx) durations.add(prescription(value).activeSec);
    for (const seconds of [value.hold,value.defaultHold]) if (seconds>0) durations.add(seconds);
    Object.values(value).forEach(collect);
  }
  collect(data);
  const packs=JSON.parse(read("assets/audio/manifest.json")).voices;
  assert.equal(Object.keys(packs).length,4);
  for (const [id,pack] of Object.entries(packs)) {
    for (const seconds of durations) for (const interval of [100,125]) {
      const endsAt=seconds*1000, clock={spokenMarks:new Set()};
      const marks=[...(seconds>=30?[Math.floor(seconds/2)]:[]),...(seconds>=20?[10]:[]),0];
      const events=[];
      let now=0;
      const coach={
        cueDuration(key){ const c=pack.cues[key]; return (c.end-c.start)/pack.playbackRate; },
        async play(key){
          events.push(key);
          if (key==="inhale" || key==="exhale") {
            const next=marks.map(s=>endsAt-s*1000).find(t=>t>now);
            assert.ok(now+this.cueDuration(key)*1000+350<=next,
              `${id} ${seconds}s ${interval}ms tick at ${now}ms cut off ${key}`);
          }
          return true;
        }
      };
      for (;now<endsAt;now+=interval) await guideBreath(clock,seconds,endsAt,now/1000,now,coach);
      if (seconds>=20) {
        assert.ok(events.includes("inhale") && events.includes("exhale"));
        assert.equal(events.filter(k=>k==="left_10s").length,1);
      }
      assert.equal(events.filter(k=>k==="halfway").length,Number(seconds>=30));
    }
  }
});

test("busy opening cues can retry, and a slow decode cannot overrun a milestone", async () => {
  const clock={spokenMarks:new Set()};
  let calls=0;
  const coach={cueDuration:()=>1,play:async()=>++calls>1};
  await guideBreath(clock,30,30000,0,0,coach);
  assert.equal(clock.lastBreath,null);
  await guideBreath(clock,30,30000,.1,100,coach);
  assert.equal(clock.lastBreath,"inhale");
  await guideBreath(clock,30,30000,14,14000,coach);
  assert.equal(clock.lastBreath,"exhale");
  assert.equal(calls,2);
  const mock=studio();
  await mock.coach.unlock();
  assert.equal(await mock.coach.play("inhale",{deadline:Date.now()+1000}),false);
  assert.equal(mock.sources.length,0);
});

for (const lag of [300,900,1500]) {
  test(`priority deadlines survive a ${lag}ms sprite decode`, async t => {
    t.mock.timers.enable({apis:["Date"],now:100000});
    for (const key of ["halfway","left_10s","switch_sides"]) {
      const {coach,engine,ctx,sources,spoken}=studio();
      engine.unlock();
      const decode=ctx.decodeAudioData;
      ctx.decodeAudioData=bytes=>{
        t.mock.timers.tick(lag);
        ctx.currentTime+=lag/1000;
        return decode(bytes);
      };
      const now=Date.now(), clock={spokenMarks:new Set()};
      const played=key==="switch_sides"
        ? await coach.play(key,{now,delay:.35,deadline:now+3000})
        : await guideBreath(clock,30,now+(key==="halfway"?15000:10000),key==="halfway"?15:20,now,coach);
      const fits=key==="left_10s" || (key==="halfway" ? lag<=900 : lag<=350);
      assert.equal(played,fits,key);
      assert.equal(sources.length,Number(fits));
      assert.equal(spoken.length,0);
      if (fits && key==="switch_sides") assert.equal(sources[0].startArgs[0],5.35);
      coach.stop();
    }
  });
}

test("pausing 200ms into the side change retains only unstarted speech and resumes it once", async t => {
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  const {host,ctx,sources}=studio();
  ctx.createOscillator=()=>({frequency:{},connect:dest=>dest,start(){},stop(){}});
  const app=client({win:{...host,addEventListener(){},scrollTo(){}},
    initial:{voiceGender:"female",voiceLang:"en",voiceGuidance:true,zenMusic:false}});
  app.navigation.page="Today";
  app.document.hidden=false;
  const session=app.sessionFor("lb",app.live.today);
  app.state.positions[session.key]=session.moves.findIndex(m=>prescription(m).bilateral);
  await app.autoActions.startAuto();
  await app.audio.pack("en-f");
  app.auto.deadline=Date.now();
  app.syncAuto();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(app.auto.phase,"switch");
  const changes=()=>sources.filter(s=>s.startArgs?.[1]===20);
  assert.equal(changes()[0].startArgs[0],5.35);
  ctx.currentTime=5.2;
  t.mock.timers.tick(200);
  app.autoActions.pauseAuto();
  assert.ok(changes()[0].stopped);
  assert.equal(app.auto.pendingCue,"switch_sides");
  t.mock.timers.tick(5000);
  ctx.currentTime=10.2;
  app.autoActions.pauseAuto();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(changes()[1].startArgs[0],10.2);
  ctx.currentTime=10.3;
  app.autoActions.pauseAuto();
  app.autoActions.pauseAuto();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(changes().length,2);
  app.autoActions.exitAuto();
});

test("a resumed switch requires the decoded duration plus a quarter second", async () => {
  const {coach,sources}=studio();
  await coach.unlock();
  assert.equal(await coach.play("switch_sides",{deadline:Date.now()+2649}),false);
  assert.equal(sources.length,0);
  assert.equal(await coach.play("switch_sides",{deadline:Date.now()+2700}),true);
  assert.equal(sources.length,1);
  coach.stop();
});

test("device speech can announce the switch but cannot occupy the next hold", async t => {
  t.mock.timers.enable({apis:["Date","setTimeout"],now:10000});
  const {host,coach,spoken}=studio();
  host.location={protocol:"file:"};
  await coach.unlock();
  assert.equal(await coach.play("switch_sides",{delay:.35,deadline:13000}),true);
  t.mock.timers.tick(349);
  assert.equal(spoken.length,0);
  t.mock.timers.tick(1);
  assert.equal(spoken[0].text,voicePhrase("switch_sides","en"));
  t.mock.timers.tick(2650);
  assert.equal(spoken[0].onend,null);
});

test("file, failed fetch and failed decode fall back to calm device speech", async () => {
  for (const failure of ["file","fetch","decode"]) {
    const {host,coach,ctx,requests,spoken} = studio();
    if (failure==="file") host.location={protocol:"file:"};
    if (failure==="fetch") host.fetch=async()=>{throw Error("offline");};
    if (failure==="decode") ctx.decodeAudioData=async()=>{throw Error("decode");};
    await coach.unlock();
    assert.equal(await coach.play("preview"),true);
    if (failure==="file") assert.deepEqual(requests,[]);
    assert.equal(spoken[0].text,voicePhrase("preview","en"));
    assert.equal(spoken[0].voice.name,"Samantha (Enhanced)");
    assert.ok(spoken[0].rate<=.9);
    coach.stop();
  }
});

test("settings, Auto and backups retain music independently of voice and language", async () => {
  const app=client();
  assert.equal(localState({zenMusic:"false"}).zenMusic,true);
  assert.match(app.settingsView(), /id="voiceGuidance" checked.*id="voiceLang".*data-action="voiceGender".*data-action="testVoice".*id="zenMusic" checked/s);
  app.changeSetting({target:{id:"zenMusic",checked:false}});
  assert.equal(parseBackup(serializeBackup(app.state)).state.zenMusic,false);
  app.autoActions.toggleMusic();
  assert.equal(app.state.zenMusic,true);
  app.changeSetting({target:{id:"voiceLang",value:"yue"}});
  app.settingsActions.voiceGender("male");
  const mock=mockSpeechHost();
  const coach=createVoiceCoach(mock.host,()=>({enabled:app.state.voiceGuidance,lang:app.state.voiceLang,gender:app.state.voiceGender}));
  assert.equal(await coach.play("inhale"),true);
  assert.equal(mock.spoken[0].voice.name,"WanLung");
  assert.equal(mock.spoken[0].text,"慢慢吸氣。");
  app.autoActions.toggleVoice();
  assert.equal(await coach.play("preview"),false);
  assert.equal(app.state.zenMusic,true);
  coach.stop();
  assert.equal(mock.cancels,1);
  const single=mockSpeechHost([{lang:"zh-HK",name:"Sinji",localService:true}]);
  const singleCoach=createVoiceCoach(single.host,()=>({lang:"yue",gender:"male"}));
  await singleCoach.play("inhale");
  assert.ok(single.spoken[0].pitch<=.86);
  singleCoach.stop();
});

test("a mixed-generation voice pack refreshes the manifest once and never decodes mismatched bytes", async () => {
  for (const recover of [true,false]) {
    const {host,engine,coach,ctx,sources}=studio();
    host.crypto=webcrypto;
    const digest=value=>createHash("sha256").update(value).digest("hex");
    const decoded=[];
    let catalogs=0, downloads=0;
    host.fetch=async (file,options)=>{
      assert.equal(options?.cache,(file.endsWith("json") ? catalogs : downloads) ? "reload" : undefined);
      if (file==="audio/manifest.json") {
        const fresh=++catalogs===2 && recover;
        return {ok:true,json:async()=>({voices:{"en-f":{
          file:"voice-en-f.mp3",sha256:digest(fresh?"new":"old"),playbackRate:1,
          cues:{preview:{start:fresh?4:1,end:5}}
        }}})};
      }
      downloads++;
      return {ok:true,arrayBuffer:async()=>new TextEncoder().encode("new").buffer};
    };
    ctx.decodeAudioData=async bytes=>{ decoded.push(new TextDecoder().decode(bytes)); return {}; };
    engine.unlock();
    if (recover) assert.equal(await coach.play("preview"),true);
    else assert.equal(await engine.pack("en-f"),null);
    assert.deepEqual([catalogs,downloads],[2,2]);
    assert.deepEqual(decoded,recover?["new"]:[]);
    assert.deepEqual(sources.map(s=>s.startArgs),recover?[[5,4,1]]:[]);
    coach.stop();
  }
});

test("without Web Crypto, verify byte count before decode and duration afterwards, retrying once", async () => {
  for (const fault of ["size","duration","missing"]) for (const recover of [false,true]) {
    const {engine,host,ctx}=studio();
    const fetch=host.fetch, decode=ctx.decodeAudioData, modes=[];
    let decoded=0;
    host.fetch=async (file,options)=>{
      modes.push(options?.cache);
      const response=await fetch(file);
      if (!file.endsWith(".json") && !(recover && options?.cache==="reload")) {
        response.arrayBuffer=async()=>({byteLength:fault==="size"?9:10,duration:fault==="missing"?undefined:24.36});
      }
      return response;
    };
    ctx.decodeAudioData=bytes=>{ decoded++; return decode(bytes); };
    engine.unlock();
    assert.equal(!!await engine.pack("en-f"),recover);
    assert.equal(decoded,fault==="size"?Number(recover):2);
    assert.deepEqual(modes,[undefined,undefined,"reload","reload"]);
  }
});

test("stopping music during a failed request leaves the next play free to retry", async () => {
  const {engine,host,sources}=studio();
  const fetch=host.fetch;
  let attempts=0;
  host.fetch=async file=>{
    if (file.endsWith(".mp3") && ++attempts===1) throw Error("offline");
    return fetch(file);
  };
  engine.unlock();
  const pending=engine.setMusic(true);
  await engine.setMusic(false);
  await pending;
  assert.equal(sources.length,0);
  await engine.setMusic(true);
  assert.equal(attempts,2);
  assert.equal(sources[0].loop,true);
});

test("a shell-only service worker update refetches the catalog and reuses all five MP3s", async () => {
  const stores=new Map();
  async function install(script) {
    const requests=[], listeners={};
    vm.runInNewContext(script,{
      self:{addEventListener:(type,fn)=>{listeners[type]=fn;},skipWaiting(){}},
      Request:class { constructor(url){this.url=url;} },
      caches:{open:async name=>{
        if (!stores.has(name)) stores.set(name,new Set());
        const paths=stores.get(name);
        return {match:url=>paths.has(url),put:req=>paths.add(req.url)};
      }},
      fetch:async req=>{requests.push(req.url); return {status:200,type:"basic",redirected:false};}
    });
    let done;
    listeners.install({waitUntil:promise=>{done=promise;}});
    await done;
    return requests.filter(path=>path.startsWith("audio/"));
  }
  const worker=read("dist/sw.js");
  assert.equal((await install(worker)).length,6);
  assert.deepEqual(await install(worker.replace(/const SHELL_HASH = .*?;/,'const SHELL_HASH = "next";')),["audio/manifest.json"]);
  const cache=Array.from(stores.keys()).find(name=>/^goodstretch-audio-v[0-9a-f]+$/.test(name));
  assert.equal(stores.get(cache).size,5);
});

test("a hash retry bypasses and repairs both worker caches for subsequent offline plays", async () => {
  const scope="https://example.org/app/", handlers={}, stored=new Map(), fetched=[];
  const key=req=>req.url ?? req;
  const cache={match:async req=>stored.get(key(req)),put:async (req,response)=>stored.set(key(req),response)};
  vm.runInNewContext(read("dist/sw.js"),{
    URL, self:{registration:{scope},location:new URL(scope),addEventListener:(event,fn)=>{handlers[event]=fn;}},
    caches:{open:async()=>cache},
    fetch:async req=>{
      fetched.push(key(req));
      return {status:200,type:"basic",redirected:false,clone(){return this;},bytes:"fresh"};
    }
  });
  for (const path of ["audio/manifest.json","audio/voice-en-f.mp3"]) {
    const url=scope+path;
    stored.set(url,{bytes:"stale"});
    function readAsset(mode) {
      let promise;
      handlers.fetch({request:new Request(url,{cache:mode}),respondWith:p=>{promise=p;}});
      return promise;
    }
    assert.equal((await readAsset("default")).bytes,"stale");
    assert.equal((await readAsset("reload")).bytes,"fresh");
    assert.equal((await readAsset("default")).bytes,"fresh");
  }
  assert.deepEqual(fetched,[scope+"audio/manifest.json",scope+"audio/voice-en-f.mp3"]);
});

test("offline audio reload falls back to the cached full sprite or requested byte range", async () => {
  const scope="https://example.org/app/", handlers={}, url=scope+"audio/voice-en-f.mp3";
  let attempts=0;
  const worker=read("dist/sw.js");
  assert.equal((worker.match(/cacheable\(response\)/g)||[]).length,4);
  vm.runInNewContext(worker,{
    URL,Response,self:{registration:{scope},location:new URL(scope),addEventListener:(type,fn)=>{handlers[type]=fn;}},
    caches:{open:async name=>{
      assert.match(name,/^goodstretch-audio-v/);
      return {match:async key=>key===url?new Response("cached"):null};
    }},
    fetch:async()=>{ attempts++; throw Error("offline"); }
  });
  for (const range of [false,true]) {
    let pending;
    const request=new Request(url,{cache:"reload",headers:range?{Range:"bytes=1-3"}:{}});
    handlers.fetch({request,respondWith:p=>{pending=p;}});
    const response=await pending;
    assert.equal(response.status,range?206:200);
    assert.equal(await response.text(),range?"ach":"cached");
  }
  assert.equal(attempts,2);
});

test("suspended and interrupted clocks skip wall-clock expiries and release the next breath", async () => {
  for (const state of ["suspended","interrupted"]) {
    const {host,ctx,coach,engine,sources,gains}=studio();
    let oscillators=0;
    ctx.createOscillator=()=>{ oscillators++; throw Error("delayed chime"); };
    const app=client({win:{...host,addEventListener(){},scrollTo(){}}});
    await app.startTimer("rest",5);
    await coach.unlock();
    await engine.setMusic(true);
    ctx.state=state;
    app.state.rest.endsAt=Date.now()-1;
    app.tickTimers();
    assert.equal(app.state.rest,null);
    assert.equal(oscillators,0);
    assert.equal(await coach.play("preview",{now:1000}),false);
    assert.equal(ctx.state,state);
    assert.equal(sources.length,1);
    assert.ok(!gains[1].targets.some(([target])=>target===.54));
    ctx.state="running";
    assert.equal(await coach.play("inhale",{now:5000}),true);
    coach.stop();
  }
});

test("unlock shares the pending resume, requests playback and respects cancellation", async () => {
  const {host,ctx,coach,engine,sources}=studio();
  host.navigator={audioSession:{}};
  let release;
  ctx.resume=()=>new Promise(resolve=>{release=resolve;});
  await coach.unlock();
  const pending=engine.resuming;
  assert.ok(pending);
  assert.equal(host.navigator.audioSession.type,"playback");
  await coach.unlock();
  assert.equal(engine.resuming,pending);
  const opening=coach.play("preview");
  await Promise.resolve();
  assert.equal(sources.length,0);
  coach.stop();
  ctx.state="running";
  release();
  await opening;
  assert.equal(engine.resuming,null);
  assert.equal(sources.length,0);
  ctx.state="interrupted";
  ctx.resume=async()=>{ctx.state="running";};
  assert.equal(await coach.play("preview",{force:true,delay:.5}),true);
  assert.equal(sources[0].startArgs[0],5.5);
  coach.stop();
});

test("paused device speech resumes and a lost completion event cannot hold the duck or block breaths", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const {host,spoken}=mockSpeechHost();
  host.speechSynthesis.paused=true;
  host.speechSynthesis.resume=()=>{ host.speechSynthesis.paused=false; };
  const ducks=[];
  const coach=createVoiceCoach(host,()=>({lang:"en"}),{pack:async()=>null,duckMusic:on=>ducks.push(on)});
  assert.equal(await coach.play("inhale",{delay:.35}),true);
  assert.equal(spoken.length,0);
  t.mock.timers.tick(350);
  assert.equal(host.speechSynthesis.paused,false);
  assert.deepEqual(ducks,[true]);
  t.mock.timers.tick(3999);
  assert.equal(await coach.play("exhale"),false);
  t.mock.timers.tick(1);
  assert.deepEqual(ducks,[true,false]);
  assert.equal(await coach.play("exhale"),true);
  spoken.at(-1).onend();
  t.mock.timers.tick(5000);
  assert.deepEqual(ducks,[true,false,true,false]);
});

test("same-tab restore cancels both original native generations before replacing state", async () => {
  const cancelled=[];
  const app=client({initial:{timer:{gen:41},rest:{gen:82}},native:{
    cancelTimer(kind,gen){ cancelled.push([kind,gen,app.state===before]); }
  }});
  const before=app.state;
  app.document.value=serializeBackup(before);
  await app.settingsActions.applyRestore();
  assert.deepEqual(cancelled,[["hold",41,true],["rest",82,true]]);
  assert.notEqual(app.state,before);
  assert.ok(!app.state.timer && !app.state.rest);
});
