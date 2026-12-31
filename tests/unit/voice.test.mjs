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
  assert.deepEqual(autoMoveCueKeys({phase:"ready",moveId:"S03",variant:"phase2-ankle-25"}),["setup_S03_ankle"]);
  assert.deepEqual(autoMoveCueKeys({phase:"active",moveId:"E11",variant:"full-reach",bilateral:true}),["form_E11_full_reach"]);
  assert.deepEqual(ready(0),["setup_E04"]);
  assert.deepEqual(ready(1), ["setup_E04"]);
  assert.deepEqual(ready(4), ["halfway_routine","setup_E04"]);
  assert.deepEqual(ready(5), ["left_3","setup_E04"]);
  assert.deepEqual(ready(6), ["left_2","setup_E04"]);
  assert.deepEqual(ready(7), ["last_stretch","setup_E04"]);
  const exercises = Object.keys(data.exercises);
  assert.equal(exercises.length,22);
  for (const moveId of exercises) {
    const keys=autoMoveCueKeys({phase:"active",moveId,bilateral:true});
    assert.deepEqual(keys,["E07","E09"].includes(moveId) ? ["begin_left","form_"+moveId] : ["form_"+moveId]);
  }
  assert.deepEqual([15,20,30,45].map(restCueKey), ["rest_15","rest_20","rest_30","rest_generic"]);
  assert.deepEqual(setCueKeys(2,2,true), ["set_2_2","begin_left"]);
  assert.deepEqual(setCueKeys(2,3), ["set_2_3"]);
  assert.deepEqual(setCueKeys(3,3), ["set_3_3"]);
  for (const id of ["S03","U03"]) {
    assert.deepEqual(setCueKeys(2,2,true,id), ["set_2_2"]);
    assert.deepEqual(setCueKeys(2,3,true,id), ["set_2_3"]);
    assert.deepEqual(setCueKeys(3,3,true,id), ["set_3_3"]);
  }
  assert.equal(voicePhrase("inhale_1","yue"), "慢慢吸口氣。");
  assert.equal(voicePhrase("move_E04","en"), "Cat-cow.");
  assert.equal(voicePhrase("move_S06","yue"), "腳眼滑動。");
  assert.equal(voicePhrase("move_E09","en"), "Seated leg lift.");
  assert.equal(voicePhrase("move_E09","yue"), "坐直輕抬腿。");
  const marks = new Set();
  const tick = (remaining, phase="active") => autoCountdownCueKey({phase, seconds:40, remaining, spokenMarks:marks});
  assert.equal(tick(10, "ready"), null);
  assert.equal(tick(20), "halfway");
  assert.equal(marks.size,0);
  marks.add("halfway");
  assert.equal(tick(20), null);
  assert.equal(tick(10), "left_10s");
  marks.add("left_10s");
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
  const shared = {file:"shared-en-f.mp3",bytes:10,duration:24,playbackRate:.8,cues:{
    halfway_routine:{start:1,end:3},preview:{start:6,end:8},
    inhale_1:{start:9,end:10},left_10s_1:{start:11,end:12},complete:{start:13,end:16},
    halfway_1:{start:16,end:19},halfway_2:{start:0,end:2.4},halfway_3:{start:3,end:5.4},
    release:{start:2,end:4},switch_sides:{start:20,end:21.92},switch_right:{start:22,end:23}
  }};
  const exercise = {file:"ex-en-f-E04.mp3",bytes:10,duration:24,cues:{setup_E04:{start:4,end:5}}};
  const ex_E02 = {...exercise,file:"ex-en-f-E02.mp3",cues:{setup_E02:{start:1,end:9},form_E02:{start:10,end:14}}};
  const ex_E06 = {...exercise,file:"ex-en-f-E06.mp3",cues:{mid_E06:{start:0,end:2.4}}};
  const pack = {playbackRate:.8,shards:{shared,ex_E04:exercise,ex_E02,ex_E06}};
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
  assert.equal(coach.cueDuration("inhale_1"),2.5);
  await coach.unlock();
  assert.equal(ctx.state,"running");
  assert.equal(coach.cueDuration("inhale_1"),1.25);
  assert.equal(await coach.play(["halfway_routine","setup_E04"],{now:1000}), true);
  assert.deepEqual(sources.map(s=>s.startArgs), [[5,1,2],[7.96,4,1]]);
  assert.equal(sources[1].playbackRate.value,.8);
  assert.notEqual(sources[0].buffer,sources[1].buffer);
  assert.equal(await coach.play("inhale_1",{now:5000}),false); // still speaking
  coach.stop();
  assert.deepEqual(gains[0].ramps,[[0,5.02]]);
  assert.ok(sources.every(s=>s.stopped===5.02));
  await coach.play("left_10s_1",{now:6000,delay:.35});
  assert.equal(sources.at(-1).startArgs[0],5.35);
  sources.at(-1).onended();
  // 6000 ms + 350 ms chime + 1250 ms speech + 2600 ms quiet.
  assert.equal(await coach.play("inhale_1",{now:10199}),false);
  assert.equal(await coach.play("inhale_1",{now:10200}),true);
  assert.deepEqual(requests,["audio/manifest.json","audio/shared-en-f.mp3","audio/ex-en-f-E04.mp3"]);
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

test("the 750 ms duck hold absorbs short gaps and releases only after the final cue", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const {engine,coach,gains,sources,ctx}=studio();
  await coach.unlock();
  await engine.setMusic(true);
  await coach.play("preview");
  sources.at(-1).onended();
  t.mock.timers.tick(749);
  ctx.currentTime=5.749;
  await coach.play("left_10s_1");
  t.mock.timers.tick(600);
  assert.deepEqual(gains[1].targets,[[.28,5,.14],[.28,5.749,.14]]);
  sources.at(-1).onended();
  t.mock.timers.tick(749);
  assert.equal(gains[1].targets.length,2);
  ctx.currentTime=6.399;
  t.mock.timers.tick(1);
  assert.deepEqual(gains[1].targets.at(-1),[.54,6.399,.55]);
});

test("30 s midpoints bridge to left_10s with zero gain rise and stop or pause cancels the hold", async t => {
  t.mock.timers.enable({apis:["Date","setTimeout"],now:1798704000000});
  for (const action of ["continue","stop","pause","long"]) {
    const {engine,coach,gains,sources,ctx}=studio();
    await coach.unlock();
    await engine.setMusic(true);
    const seconds=action==="long"?40:30, half=seconds/2;
    const clock={code:action==="continue"?"E06":"E02",rotation:{halfway:1},spokenMarks:new Set()};
    const deadline=Date.now()+half*1000;
    const tick=ms=>{ ctx.currentTime+=ms/1000; t.mock.timers.tick(ms); };
    assert.ok(await guideBreath(clock,seconds,deadline,half,Date.now(),coach));
    assert.equal(sources.at(-1).cueKey,action==="continue"?"mid_E06":"halfway_2");
    tick(3000);
    sources.at(-1).onended();
    if (action==="long") {
      tick(750);
      assert.equal(gains[1].targets.at(-1)[0],.54);
      continue;
    }
    tick(1000);
    assert.deepEqual(gains[1].targets,[[.28,5,.14]]);
    if (action==="continue") {
      tick(1200); // late clock tick
      assert.ok(await guideBreath(clock,30,deadline,20.2,Date.now(),coach));
      assert.equal(sources.at(-1).cueKey,"left_10s_1");
      tick(1250);
      sources.at(-1).onended();
      tick(749);
      assert.deepEqual(gains[1].targets.map(([gain])=>gain),[.28,.28]);
      tick(1);
    } else if (action==="stop") coach.stop();
    else await engine.setMusic(false);
    assert.deepEqual(gains[1].targets.at(-1),[.54,ctx.currentTime,.55]);
    tick(5000);
    assert.equal(gains[1].targets.filter(([gain])=>gain===.54).length,1);
  }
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
        cueDuration(key){ const c=pack.shards.shared.cues[key]; return (c.end-c.start)/pack.playbackRate; },
        async play(key){
          events.push(key);
          if (/^(in|ex)hale_/.test(key)) {
            const next=marks.map(s=>endsAt-s*1000).find(t=>t>now);
            assert.ok(now+this.cueDuration(key)*1000+350<=next,
              `${id} ${seconds}s ${interval}ms tick at ${now}ms cut off ${key}`);
          }
          return true;
        }
      };
      for (;now<endsAt;now+=interval) await guideBreath(clock,seconds,endsAt,now/1000,now,coach);
      if (seconds>=20) {
        assert.ok(events.includes("inhale_1") && events.includes("exhale_1"));
        assert.equal(events.filter(k=>k.startsWith("left_10s_")).length,1);
      }
      assert.equal(events.filter(k=>k.startsWith("halfway_")).length,Number(seconds>=30));
    }
  }
});

test("busy opening cues can retry, and a slow decode cannot overrun a milestone", async () => {
  const clock={spokenMarks:new Set()};
  let calls=0;
  const coach={cueDuration:()=>1,play:async()=>++calls>1};
  await guideBreath(clock,30,30000,0,0,coach);
  assert.equal(clock.rotation.direction,undefined);
  await guideBreath(clock,30,30000,.1,100,coach);
  assert.equal(clock.rotation.direction,"inhale");
  await guideBreath(clock,30,30000,14,14000,coach);
  assert.equal(clock.rotation.direction,"inhale");
  assert.equal(calls,2);
  const mock=studio();
  await mock.coach.unlock();
  assert.equal(await mock.coach.play("inhale_1",{deadline:Date.now()+1000}),false);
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
        ? await coach.play(key,{now,delay:.35,deadline:now+7000})
        : await guideBreath(clock,30,now+(key==="halfway"?15000:10000),key==="halfway"?15:20,now,coach);
      const fits=key!=="halfway" || lag<=900;
      assert.equal(played,fits,key);
      assert.equal(sources.length,Number(fits));
      if (key==="halfway") {
        assert.equal(clock.spokenMarks.has("halfway"),fits);
        if (fits) assert.equal(sources[0].cueKey,lag===300?"halfway_1":"halfway_2");
      }
      assert.equal(spoken.length,0);
      if (key==="switch_sides") assert.equal(sources[0].startArgs[0],5+Math.max(lag/1000,.35));
      coach.stop();
    }
  });
}

test("seven-second switch replays unstarted and interrupted instructions and confirms the right hold", async t => {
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
  assert.equal(app.auto.phase,"ready");
  app.autoActions.skipAuto();
  await app.audio.pack("en-f");
  app.auto.deadline=Date.now();
  app.syncAuto();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(app.auto.phase,"switch");
  assert.equal(app.auto.seconds,7);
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
  assert.equal(changes().length,3);
  ctx.currentTime=12;
  app.autoActions.pauseAuto();
  assert.equal(app.auto.pendingCue,null);
  app.autoActions.pauseAuto();
  app.auto.deadline=Date.now();
  app.syncAuto();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(app.auto.side,"R");
  assert.equal(app.auto.phase,"active");
  assert.equal(app.auto.opening,"switch_right");
  assert.equal(sources.at(-1).startArgs[1],22);
  ctx.currentTime=sources.at(-1).cueStart+.1;
  app.autoActions.pauseAuto();
  assert.deepEqual(app.auto.pendingCue,["switch_right"]);
  app.autoActions.pauseAuto();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sources.filter(s=>s.cueKey==="switch_right").length,2);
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
  assert.equal(await coach.play("inhale_1"),true);
  assert.equal(mock.spoken[0].voice.name,"WanLung");
  assert.equal(mock.spoken[0].text,"慢慢吸口氣。");
  app.autoActions.toggleVoice();
  assert.equal(await coach.play("preview"),false);
  assert.equal(app.state.zenMusic,true);
  coach.stop();
  assert.equal(mock.cancels,1);
  const single=mockSpeechHost([{lang:"zh-HK",name:"Sinji",localService:true}]);
  const singleCoach=createVoiceCoach(single.host,()=>({lang:"yue",gender:"male"}));
  await singleCoach.play("inhale_1");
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
          playbackRate:1,shards:{shared:{file:"shared-en-f.mp3",bytes:3,duration:5,sha256:digest(fresh?"new":"old"),
          cues:{preview:{start:fresh?4:1,end:5}}}}
        }}})};
      }
      downloads++;
      return {ok:true,arrayBuffer:async()=>new TextEncoder().encode("new").buffer};
    };
    ctx.decodeAudioData=async bytes=>{ decoded.push(new TextDecoder().decode(bytes)); return {duration:5}; };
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
  for (const fault of ["size","duration","missing","exception"]) for (const recover of [false,true]) {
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
    ctx.decodeAudioData=async bytes=>{
      decoded++;
      if (fault==="exception" && (!recover || decoded===1)) throw Error("bad frame");
      return decode(bytes);
    };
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

test("clean install and shell-only updates request only the catalog, never MP3s", async () => {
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
  assert.deepEqual(await install(worker),["audio/manifest.json"]);
  assert.deepEqual(await install(worker.replace(/const SHELL_HASH = .*?;/,'const SHELL_HASH = "next";')),["audio/manifest.json"]);
  const cache=Array.from(stores.keys()).find(name=>/^goodstretch-audio-v[0-9a-f]+$/.test(name));
  assert.equal(cache,undefined);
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
  for (const path of ["audio/manifest.json","audio/shared-en-f.mp3"]) {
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
  assert.deepEqual(fetched,[scope+"audio/manifest.json",scope+"audio/shared-en-f.mp3"]);
});

test("offline audio reload falls back to the cached full sprite or requested byte range", async () => {
  const scope="https://example.org/app/", handlers={}, url=scope+"audio/shared-en-f.mp3";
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
    assert.equal(await coach.play("inhale_1",{now:5000}),true);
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
  await Promise.all([opening,pending]);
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
  assert.equal(await coach.play("inhale_1",{delay:.35}),true);
  assert.equal(spoken.length,0);
  t.mock.timers.tick(350);
  assert.equal(host.speechSynthesis.paused,false);
  assert.deepEqual(ducks,[true]);
  t.mock.timers.tick(3999);
  assert.equal(await coach.play("exhale_1"),false);
  t.mock.timers.tick(1);
  assert.deepEqual(ducks,[true,false]);
  assert.equal(await coach.play("exhale_1"),true);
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

test("Cantonese refuses Mandarin-only devices and an empty voice list", async () => {
  for (const list of [[],[{lang:"zh-CN",name:"Microsoft Yunxi"}],
    ["Mandarin","Putonghua","普通話","國語","Xiaoxiao","Yunxi","Yunjian","Yunyang","Xiaoyi","Xiaochen","zh-CN","cmn"]
      .map(name=>({lang:"zh-HK",name})),
    [{lang:"zh-HK",name:"Female",voiceURI:"zh-HK-Mandarin"}]]) {
    const {host,spoken}=mockSpeechHost(list);
    assert.equal(pickCalmVoice(list,"yue").voice,null);
    const coach=createVoiceCoach(host,()=>({lang:"yue"}));
    assert.equal(await coach.play("preview"),false);
    assert.deepEqual(spoken,[]);
  }
});

test("a dropped exhale cannot repeat inhale, and rotation commits only on success", async () => {
  const clock={spokenMarks:new Set()}, heard=[];
  const coach={cueDuration:()=>1,async play(key,{now}) {
    if (now===4000) return false;
    heard.push(key);
    return true;
  }};
  for (const sec of [0,4,10,14,20,24,30]) await guideBreath(clock,80,80000,sec,sec*1000,coach);
  assert.deepEqual(heard,["inhale_1","exhale_1","inhale_2","exhale_2","inhale_3"]);
});

test("session rotation alternates specific mids, reserves release once and leaves switch clear", async () => {
  const rotation={}, events=[];
  for (const release of [false,true,true]) {
    const clock={spokenMarks:new Set(),rotation,release,code:"E06"};
    let end=0;
    const coach={cueDuration:()=>2,async play(key,{now,deadline}) {
      assert.ok(now>=end);
      end=now+2000;
      assert.ok(end+350<=deadline);
      events.push(key);
      return true;
    }};
    for (let now=0;now<30000;now+=125) await guideBreath(clock,30,30000,now/1000,now,coach);
  }
  assert.deepEqual(events.filter(k=>/^(mid_|halfway_)/.test(k)),["mid_E06","halfway_1","mid_E06"]);
  assert.deepEqual(events.filter(k=>k.startsWith("left_10s_")),["left_10s_1","left_10s_2","left_10s_3"]);
  assert.equal(events.filter(k=>k==="release").length,2);
});

test("tight ready windows drop the optional prefix but keep the full setup",async () => {
  const {coach,sources}=studio();
  await coach.unlock();
  assert.equal(await coach.play(["halfway_routine","setup_E04"],{deadline:Date.now()+3000}),true);
  assert.deepEqual(sources.map(s=>s.startArgs),[[5,4,1]]);
  coach.stop();
});

test("warm uses two transfers, no PCM, then evicts past and switched voice shards",async () => {
  const {host,engine,ctx}=studio();
  host.navigator={serviceWorker:{controller:{}}};
  let active=0, peak=0, decodes=0;
  const requested=[];
  const voices={};
  for (const voice of ["en-f","yue-m"]) {
    const shards={};
    for (const id of ["shared","ex_E01","ex_E02","ex_E03","ex_E04"]) {
      shards[id]={file:voice+id,bytes:1,duration:2,cues:{}};
    }
    voices[voice]={playbackRate:1,shards};
  }
  host.fetch=async path=>({ok:true,json:async()=>({voices}),arrayBuffer:async()=>{
    requested.push(path);
    peak=Math.max(peak,++active);
    await new Promise(resolve=>setImmediate(resolve));
    active--;
    return new ArrayBuffer(1);
  }});
  ctx.decodeAudioData=async()=>{decodes++;return {duration:2};};
  await engine.warm("en-f",["E01","E02","E03","E01"],false);
  assert.equal(peak,2);
  assert.equal(decodes,0);
  assert.deepEqual(requested,["audio/en-fshared","audio/en-fex_E01","audio/en-fex_E02","audio/en-fex_E03"]);
  engine.unlock();
  await engine.prepare("en-f","E01","E02");
  await engine.prepare("en-f","E02","E03");
  await engine.prepare("en-f","E01","E02");
  assert.equal(decodes,4); // E03 was evicted while still transferring.
  await engine.prepare("yue-m","E01");
  await engine.prepare("en-f","E01");
  assert.equal(decodes,8);
});

test("an evicted decode cannot return an old clip or overwrite the replacement",async () => {
  const {engine,ctx}=studio();
  engine.unlock();
  let resolveOld;
  const decode=ctx.decodeAudioData;
  ctx.decodeAudioData=()=>new Promise(resolve=>{resolveOld=resolve;});
  const stale=engine.pack("en-f",["setup_E02"]);
  await new Promise(resolve=>setImmediate(resolve));
  engine.select("yue-m");
  ctx.decodeAudioData=decode;
  const fresh=await engine.pack("en-f",["setup_E02"]);
  resolveOld({duration:24});
  assert.equal(await stale,null);
  assert.equal((await engine.pack("en-f",["setup_E02"])).cues.setup_E02.buffer,fresh.cues.setup_E02.buffer);
});

test("setup and form restart after a mid-cue pause, with room for the whole replay",async t => {
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  const {host,ctx,sources}=studio();
  const app=client({win:{...host,addEventListener(){},scrollTo(){}},initial:{zenMusic:false}});
  app.navigation.page="Today";
  app.document.hidden=false;
  await app.autoActions.startAuto();
  for (const [key,start,duration] of [["setup_E02",1,10],["form_E02",10,5]]) {
    if (key.startsWith("form")) app.autoActions.skipAuto();
    await new Promise(resolve=>setImmediate(resolve));
    const first=sources.at(-1);
    assert.equal(first.startArgs[1],start);
    ctx.currentTime+=2;
    t.mock.timers.tick(2000);
    app.auto.deadline=Date.now()+2000;
    app.autoActions.pauseAuto();
    assert.deepEqual(app.auto.pendingCue,[key]);
    assert.ok(first.stopped);
    t.mock.timers.tick(30000);
    ctx.currentTime+=30;
    app.autoActions.pauseAuto();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(app.auto.pendingCue,null);
    assert.ok(app.auto.deadline-Date.now()>duration*1000);
    assert.notEqual(sources.at(-1),first);
    assert.equal(sources.at(-1).startArgs[1],start);
  }
  app.autoActions.exitAuto();
});

test("cold offline setup pauses with a retry until the selected voice is available",async () => {
  const {host,sources,requests}=studio();
  const win={...host,speechSynthesis:null,fetch:async()=>{throw Error("offline");},addEventListener(){},scrollTo(){}};
  const app=client({win,initial:{zenMusic:true}});
  app.navigation.page="Today";
  app.document.hidden=false;
  await app.autoActions.startAuto();
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(app.auto.paused && app.auto.setupFailed);
  assert.deepEqual(app.auto.pendingCue,["setup_E02"]);
  assert.equal(app.auto.remaining,15000);
  assert.match(app.todayView(),/Resume to retry/);
  win.fetch=host.fetch;
  app.autoActions.pauseAuto();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(app.auto.paused,false);
  assert.equal(app.auto.setupFailed,false);
  assert.ok(requests.includes("audio/ex-en-f-E02.mp3"));
  assert.equal(sources.at(-1).startArgs[1],1);
  app.autoActions.exitAuto();
});

test("mid coaching leaves 2.6 seconds of quiet after the last syllable",async () => {
  const clock={code:"E06",spokenMarks:new Set()};
  const heard=[];
  const coach={cueDuration:key=>key==="mid_E06"?1:0.5,async play(key){heard.push(key);return true;}};
  for (const now of [15000,16050,18599]) await guideBreath(clock,30,30000,now/1000,now,coach);
  assert.deepEqual(heard,["mid_E06"]);
  assert.equal(clock.quietUntil,18600);
  await guideBreath(clock,30,30000,18.6,18600,coach);
  assert.deepEqual(heard,["mid_E06","exhale_1"]);
});

test("an exhale in the opening form makes inhale the first available breath in either language", async () => {
  for (const voiceLang of ["en","yue"]) {
    const app=client({initial:{voiceLang,zenMusic:false}});
    app.navigation.page="Today";
    app.document.hidden=false;
    await app.autoActions.startAuto();
    app.autoActions.skipAuto();
    const clock=app.auto, heard=[];
    assert.deepEqual(clock.opening,["form_E02"]);
    assert.equal(clock.lastBreath,"exhale");
    const coach={cueDuration:()=>1,async play(key){ heard.push(key); return true; }};
    for (const t of [8,10,14]) await guideBreath(clock,40,40000,t,t*1000,coach);
    assert.deepEqual(heard,["inhale_1","exhale_1"]);
    app.autoActions.exitAuto();
  }
});

test("form_S01 seeds inhale and clears the previous direction without resetting cue rotation", async () => {
  for (const voiceLang of ["en","yue"]) {
    const app=client({initial:{voiceLang,zenMusic:false,sportPacks:{ski:true},skiPhase:"phase1",positions:{phase1:2}}});
    app.navigation.page="Today";
    app.document.hidden=false;
    app.sessionFor("ski",app.live.today);
    await app.autoActions.startAuto();
    app.auto.rotation={direction:"exhale",exhale:1};
    app.autoActions.skipAuto();
    const clock=app.auto, heard=[];
    assert.deepEqual(clock.opening,["form_S01"]);
    assert.equal(clock.lastBreath,"inhale");
    assert.equal(clock.rotation.direction,undefined);
    const coach={cueDuration:()=>1,async play(key){ heard.push(key); return true; }};
    for (const t of [10,14]) await guideBreath(clock,40,40000,t,t*1000,coach);
    assert.deepEqual(heard,["exhale_2"]);
    app.autoActions.exitAuto();
  }
});

test("a refused midpoint stays eligible, falls back to the shortest cue and leaves the final ten quiet",async () => {
  const clock={code:"E06",spokenMarks:new Set(),release:true}, heard=[];
  const durations={mid_E06:4.2,halfway_1:4,halfway_2:2,halfway_3:3};
  const coach={
    cueDuration:key=>durations[key] ?? 1,
    async play(key,{now}) {
      if (now===15000) return false;
      if (key.startsWith("halfway_")) assert.ok(!clock.spokenMarks.has("halfway"));
      heard.push(key);
      return true;
    }
  };
  for (const t of [15,15.1,20,24,25,26,28,29]) {
    await guideBreath(clock,30,30000,t,t*1000,coach);
    assert.equal(clock.spokenMarks.has("halfway"),t>15);
  }
  assert.deepEqual(heard,["halfway_2","left_10s_1","release"]);
});

test("30-second holds deliver a midpoint with at least 900 ms to spare on every shipped voice", async () => {
  for (const pack of Object.values(JSON.parse(read("assets/audio/manifest.json")).voices)) {
    const cues=Object.assign({},...Object.values(pack.shards).map(file=>file.cues));
    for (const code of ["E01","E03","E06","S03","S04"]) for (const lag of [-240,-10,0,100,120]) {
      const now=15000+lag, clock={code,spokenMarks:new Set()};
      const coach={
        cueDuration:key=>(cues[key].end-cues[key].start)/pack.playbackRate,
        async play(key,{delay}) {
          assert.equal(now+delay*1000,Math.max(15000,now));
          assert.ok(now+(delay+this.cueDuration(key))*1000+900<=20000);
          return true;
        }
      };
      assert.equal(await guideBreath(clock,30,30000,now/1000,now,coach),true);
      assert.ok(clock.spokenMarks.has("halfway"));
    }
  }
});

test("an 800 ms decode leaves a full 2600 ms cooldown after the scheduled breath ends", async t => {
  t.mock.timers.enable({apis:["Date"],now:100000});
  const {engine,coach,ctx,sources}=studio();
  engine.unlock();
  const decode=ctx.decodeAudioData;
  ctx.decodeAudioData=bytes=>{
    t.mock.timers.tick(800);
    ctx.currentTime+=.8;
    return decode(bytes);
  };
  const clock={spokenMarks:new Set()};
  assert.equal(await guideBreath(clock,30,130000,0,100000,coach),true);
  assert.equal(clock.quietUntil,100800+1250+2600);
  assert.equal(clock.quietUntil,Date.now()+(sources[0].cueEnd-ctx.currentTime)*1000+2600);
  coach.stop();
});

test("pausing with 850 ms of release left replays the whole cue once and preserves the end guard",async t=>{
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  const {host,sources,ctx}=studio();
  const app=client({win:{...host,addEventListener(){},scrollTo(){}},initial:{zenMusic:false}});
  app.navigation.page="Today";
  app.document.hidden=false;
  await app.autoActions.startAuto();
  app.autoActions.skipAuto();
  await new Promise(resolve=>setImmediate(resolve));
  sources.at(-1).onended();
  const a=app.auto;
  a.deadline=Date.now()+2850;
  app.syncAuto();
  await new Promise(resolve=>setImmediate(resolve));
  const first=sources.at(-1);
  assert.equal(first.cueKey,"release");
  ctx.currentTime=first.cueEnd-.85;
  t.mock.timers.tick(1650);
  app.autoActions.pauseAuto();
  assert.equal(a.pendingCue,"release");
  t.mock.timers.tick(10000);
  app.autoActions.pauseAuto();
  await new Promise(resolve=>setImmediate(resolve));
  const replay=sources.at(-1);
  assert.equal(replay.cueKey,"release");
  assert.ok(a.deadline-Date.now()>=(replay.cueEnd-ctx.currentTime)*1000+350);
  app.syncAuto();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sources.filter(s=>s.cueKey==="release").length,2);
  app.autoActions.exitAuto();
});

test("manual +10s preloads the move and retains both reminder marks and breath rotation",async t=>{
  t.mock.timers.enable({apis:["Date","setTimeout"],now:Date.now()});
  const {host,spoken}=mockSpeechHost(), prepared=[];
  const app=client({win:{...host,addEventListener(){},scrollTo(){}}});
  app.audio.prepare=(pack,move)=>prepared.push(move);
  const ring={classList:{toggle(){}},querySelector(){return null;}};
  const query=app.document.querySelector;
  app.document.querySelector=function(selector){return selector==="#timer"?ring:query.call(this,selector);};
  const start=Date.now();
  await app.todayActions.timer(30,{id:"timer"});
  assert.deepEqual(prepared,["E02"]);
  for (const seconds of [4,10,15,17,20,24,30,32,40]) {
    t.mock.timers.tick(start+seconds*1000-Date.now());
    if ([17,32].includes(seconds)) await app.todayActions.extend();
    app.tickTimers();
    await new Promise(resolve=>setImmediate(resolve));
    spoken.at(-1)?.onend?.();
  }
  assert.equal(app.state.timer.endsAt,start+50000);
  assert.deepEqual(spoken.map(u=>u.text),["exhale_1","inhale_1","halfway_1","exhale_2","left_10s_1"].map(k=>voicePhrase(k,"en")));
  app.cancelTimers();
});

test("turning guidance back on preloads the current exercise and ready time covers the complete prefix",async () => {
  for (const [duration,expected] of [[13,15],[13.1,17],[17.31,19]]) {
    const {host}=mockSpeechHost(), prepared=[];
    const app=client({win:{...host,addEventListener(){},scrollTo(){}},initial:{voiceGuidance:false,zenMusic:false}});
    app.navigation.page="Today";
    app.document.hidden=false;
    app.audio.prepare=(pack,move)=>prepared.push(move);
    app.audio.cueDuration=(pack,key)=>key.startsWith("setup_")?10:duration-10-.46;
    await app.autoActions.startAuto();
    app.autoActions.toggleVoice();
    assert.deepEqual(prepared,["E02"]);
    while (app.auto.cursor<3) app.autoActions.skipAuto();
    assert.deepEqual(app.auto.opening,["halfway_routine","setup_E06"]);
    assert.equal(app.auto.seconds,expected);
    assert.ok(app.todayView().includes("Next up · "+expected+"s"));
    app.autoActions.exitAuto();
  }
});

test("manual holds start quietly and call the move-specific midpoint",async t=>{
  t.mock.timers.enable({apis:["Date","setTimeout"],now:Date.now()});
  const {host,spoken}=mockSpeechHost();
  const app=client({win:{...host,addEventListener(){},scrollTo(){}}});
  const ring={classList:{toggle(){}},querySelector(){return null;}};
  const query=app.document.querySelector;
  app.document.querySelector=function(selector){return selector==="#timer"?ring:query.call(this,selector);};
  app.state.timer={gen:1,started:Date.now(),endsAt:Date.now()+30000,meta:{moveId:"E06",purpose:"hold"}};
  const tick=async ms=>{
    t.mock.timers.tick(ms);
    app.tickTimers();
    await new Promise(resolve=>setImmediate(resolve));
  };
  await tick(0);
  await tick(2499);
  assert.equal(spoken.length,0);
  await tick(12501);
  assert.deepEqual(spoken.map(u=>u.text),[voicePhrase("mid_E06","en")]);
  spoken[0].onend();
});

test("start warms music without playing it and forces a second resume after preload",async ()=>{
  const {host,ctx,requests,sources}=studio();
  const app=client({win:{...host,addEventListener(){},scrollTo(){}}});
  app.navigation.page="Today";
  app.document.hidden=false;
  let resumes=0;
  ctx.resume=async()=>{if (++resumes===2) ctx.state="running";};
  await app.autoActions.startAuto();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(resumes,2);
  assert.equal(requests.filter(file=>file.endsWith("zen-loop.mp3")).length,1);
  assert.equal(sources.length,1);
  assert.equal(sources[0].startArgs[1],1);
  app.autoActions.exitAuto();
});

test("device speech failure after admission pauses ready and allows a silent retry",async ()=>{
  const {host,spoken}=mockSpeechHost();
  const app=client({win:{...host,addEventListener(){},scrollTo(){}}});
  app.navigation.page="Today";
  app.document.hidden=false;
  await app.autoActions.startAuto();
  await new Promise(resolve=>setImmediate(resolve));
  spoken[0].onerror();
  assert.ok(app.auto.setupFailed && app.auto.paused);
  app.autoActions.toggleVoice();
  app.autoActions.pauseAuto();
  assert.equal(app.auto.paused,false);
  assert.equal(app.auto.setupFailed,false);
  assert.equal(spoken.length,1);
  app.autoActions.exitAuto();
});

test("release retries a refused admission and schedules once at the audio deadline across 96 jittered holds",async () => {
  const packs=Object.values(JSON.parse(read("assets/audio/manifest.json")).voices);
  let delivered=0;
  for (const pack of packs) for (let offset=0;offset<240;offset+=10) {
    const clock={spokenMarks:new Set(),release:true,quietUntil:30000};
    const {start,end}=pack.shards.shared.cues.release;
    let attempts=0;
    const coach={cueDuration:()=>end-start,async play(key,{now,delay,deadline}){
      assert.equal(key,"release");
      assert.ok(!clock.spokenMarks.has(key));
      if (!attempts++) return false;
      assert.ok(delay>0 && delay<=1);
      assert.ok(Math.abs(now+(delay+end-start)*1000+350-deadline)<.001);
      delivered++;
      return true;
    }};
    // Include the full one-second admission window even for longer native
    // releases. Starting at 25 s can skip it after a single refusal.
    const releaseAt=30000-(end-start+.35)*1000;
    for (let now=Math.floor(releaseAt)-1240+offset;now<30000;now+=240) {
      await guideBreath(clock,30,30000,now/1000,now,coach);
    }
    assert.equal(attempts,2);
    assert.ok(clock.spokenMarks.has("release"));
  }
  assert.equal(delivered,96);
});

test("all 1,504 real-epoch automatic holds schedule one release with the 350 ms guard", async t => {
  const epoch=1798704000000, deadline=epoch+30000;
  let now=epoch;
  t.mock.method(Date,"now",()=>now);
  const counts={};
  for (const [id,pack] of Object.entries(JSON.parse(read("assets/audio/manifest.json")).voices)) {
    const cues=Object.assign({},...Object.values(pack.shards).map(file=>file.cues));
    const {ctx,sources}=studio();
    ctx.state="running";
    const coach=createVoiceCoach({},()=>({lang:id.split("-")[0],gender:id.endsWith("m")?"male":"female"}),{
      context:ctx, pack:async()=>({cues,playbackRate:pack.playbackRate}), duckMusic(){},
      cueDuration:(_,key)=>(cues[key].end-cues[key].start)/pack.playbackRate
    });
    counts[id]=0;
    for (const key of Object.keys(cues).filter(k=>/^(mid_|halfway_[123]$)/.test(k))) {
      for (const cadence of [100,125,240]) for (let offset=0;offset<cadence;offset+=10) {
        const clock={code:key.startsWith("mid_")?key.slice(4):"E02",spokenMarks:new Set(),
          rotation:key.startsWith("mid_")?{}:{halfway:Number(key.at(-1))-1},release:true,quietUntil:epoch+15000};
        const first=sources.length;
        for (let ms=offset;ms<30000;ms+=cadence) {
          now=epoch+ms;
          ctx.currentTime=ms/1000;
          const source=sources.at(-1);
          if (source?.onended && source.cueEnd<=ctx.currentTime) {
            source.onended();
            source.onended=null;
          }
          await guideBreath(clock,30,deadline,ms/1000,Date.now(),coach);
        }
        const heard=sources.slice(first);
        assert.deepEqual(heard.map(s=>s.cueKey),[key,"left_10s_1","release"],id);
        assert.ok(Math.abs(heard.at(-1).cueEnd-29.65)<1e-6,id);
        counts[id]++;
      }
    }
  }
  assert.deepEqual(counts,{"en-f":376,"en-m":376,"yue-f":376,"yue-m":376});
});

test("worker stores only full selected assets, including first Range fetch and music", async () => {
  const scope="https://example.org/app/", handlers={}, stored=new Map(), fetched=[];
  let status=206;
  vm.runInNewContext(read("dist/sw.js"),{
    URL,Response,self:{registration:{scope},location:new URL(scope),addEventListener:(type,fn)=>{handlers[type]=fn;}},
    caches:{open:async name=>{
      assert.match(name,/^goodstretch-audio-v/);
      return {match:async url=>stored.get(url)?.clone(),put:async (url,response)=>stored.set(url,response)};
    }},
    fetch:async url=>{
      fetched.push(url);
      const response=new Response("abcdef",{status});
      Object.defineProperty(response,"type",{value:"basic"});
      return response;
    }
  });
  function get(file,range=false) {
    let pending;
    handlers.fetch({request:new Request(scope+"audio/"+file,{headers:range?{Range:"bytes=1-3"}:{}}),
      respondWith:p=>{pending=p;}});
    return pending;
  }
  await get("shared-en-f.mp3");
  assert.equal(stored.size,0);
  status=200;
  for (const file of ["shared-en-f.mp3","ex-en-f-E02.mp3","zen-loop.mp3"]) {
    assert.equal(await (await get(file,true)).text(),"bcd");
    assert.equal(await (await get(file)).text(),"abcdef");
  }
  assert.equal(stored.size,3);
  assert.equal(fetched.length,4);
});

test("every real active opening fits before the first reminder on all three timer cadences",async () => {
  const packs=JSON.parse(read("assets/audio/manifest.json")).voices;
  const moves=[...data.weeks,...data.skiProgram.phases,data.gentleDay,data.postureProgram].flatMap(g=>g.moves);
  for (const pack of Object.values(packs)) {
    const cues=Object.assign({},...Object.values(pack.shards).map(file=>file.cues));
    const length=key=>cues[key].end-cues[key].start;
    for (const move of moves) {
      const {bilateral,activeSec:seconds,sets}=prescription(move);
      const keys=autoMoveCueKeys({phase:"active",moveId:move.id,variant:move.variant,bilateral});
      const opening=.35+keys.reduce((t,k)=>t+length(k),0)+.46*(keys.length-1);
      assert.ok(opening+.35<=seconds-(seconds>=30?Math.floor(seconds/2):seconds>=20?10:0),move.id);
      for (const interval of [100,125,240]) {
        const clock={spokenMarks:new Set(),code:move.id,release:!bilateral};
        let until=opening*1000;
        const heard=[];
        const coach={cueDuration:length,async play(key,{now,delay,deadline}){
          if (now<until) return false;
          until=now+(length(key)+delay)*1000;
          assert.ok(until+350<=deadline+1e-6,key);
          const phase=now%10000;
          if (key.startsWith("inhale_")) assert.ok(phase<4000 && phase+length(key)*1000<=4000+1e-6);
          if (key.startsWith("exhale_")) assert.ok(phase>=4000 && phase+length(key)*1000<=10000+1e-6);
          heard.push(key);
          return true;
        }};
        for (let t=0;t<seconds*1000;t+=interval) await guideBreath(clock,seconds,seconds*1000,t/1000,t,coach);
        assert.equal(heard.filter(k=>k==="release").length,Number(!bilateral),move.id);
        if (sets>1) assert.ok(setCueKeys(2,sets,bilateral).reduce((sum,k)=>sum+length(k)+.46,0)<seconds);
      }
    }
  }
});
