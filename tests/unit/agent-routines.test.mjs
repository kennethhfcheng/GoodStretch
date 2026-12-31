import test from "node:test";
import assert from "node:assert/strict";
import {client,alertEvent} from "./_harness.mjs";
import {parseAgentRoutine,parseYoutube,timedMove,validMove} from "../../web/src/core/stretch-builder.js";
import {parseBackup,serializeBackup} from "../../web/src/core/backup.js";
import {prescription} from "../../web/src/core/prescription.js";

const id="Abc-def_109";
const custom={name:"Against wall",cue:"<b>long neck</b>",bilateral:true,youtube:id};
const raw={schema:"goodstretch.routine.v1",name:"辦公室",useYoutubeInAuto:true,moves:[
  custom,{name:"Timer only"},{id:"E06",video:{url:"https://youtu.be/"+id+"?t=45s",end:90,title:"Demo",channel:"Trainer"}}
]};
const restored=r=>parseBackup(serializeBackup({stretchRoutines:[r]})).state.stretchRoutines[0];

test("Only recognized YouTube hosts, paths, IDs and bounded timestamps become canonical video fields",()=>{
  assert.deepEqual(parseYoutube(id),{id});
  for (const prefix of ["https://youtu.be/","https://youtube.com/shorts/","https://www.youtube.com/embed/",
    "https://www.youtube-nocookie.com/embed/","youtube.com/embed/"]) {
    assert.deepEqual(parseYoutube(prefix+id+"?t=1m30s&end=120"),{id,start:90,end:120});
  }
  assert.deepEqual(parseYoutube("https://m.youtube.com/watch?v="+id+"&start=45&end=43200"),{id,start:45,end:43200});
  for (const value of ["https://youtube.com.evil.com/watch?v="+id,"https://youtube.com@evil.com/"+id,
    "https://www.youtube-nocookie.com/watch?v="+id,"https://evil.com@youtu.be/"+id,
    "javascript:alert(0)",id+"0","",42,null,{},...["?t=-1","?t=1.2","?t=12h1s","?end=0","?start=45&end=45","?end=43201","?t="].map(x=>"https://youtu.be/"+id+x)])
    assert.throws(()=>parseYoutube(value));
});

test("Agent handoff normalizes defaults, drops autoplay consent and preserves video metadata on human save",()=>{
  const r=parseAgentRoutine(JSON.stringify(raw));
  assert.equal(r.useYoutubeInAuto,false);
  assert.deepEqual(r.moves[0],{id:"custom:0",name:custom.name,cue:custom.cue,bilateral:true,hold:30,rest:15,sets:1,video:{id}});
  assert.ok(prescription(timedMove(r.moves[0])).bilateral);
  assert.ok(r.moves.every(validMove));
  assert.deepEqual(r.moves[2].video,{id,start:45,end:90,title:"Demo",channel:"Trainer"});
  const saved={...r,id:"saved",useYoutubeInAuto:true};
  assert.deepEqual(restored(saved),saved);
  assert.equal(parseAgentRoutine(saved).useYoutubeInAuto,false);
  for (const video of [{id:"invalid"},{id,end:1.2},{id,start:-1},{id,start:null},{id,start:21,end:20},{id,url:"https://bad"},
    {id,title:7},{id,channel:"x".repeat(201)}]) assert.throws(()=>restored({...saved,moves:[{...r.moves[0],video}]}));
  assert.throws(()=>restored({...saved,useYoutubeInAuto:"yes"}));
  assert.throws(()=>restored({...saved,moves:[{...r.moves[0],name:""}]}));
});

test("Malformed agent routines fail before preview",()=>{
  for (const value of [null,{},[],{...raw,name:" "},{...raw,schema:"wrong"},{...raw,useYoutubeInAuto:1},
    {...raw,moves:[]},'{"name":"ok","moves":[{"id":"E01","__proto__":{}}]}',
    JSON.stringify({...raw,junk:"字".repeat(12000)}),
    ...[{id:"E13"},{id:"custom:x"},{id:"custom:!" ,name:"A"},{name:" "},{name:"A",bilateral:1},
      {name:"A",cue:[]},{id:"E02",hold:null},{id:"E01",rest:181},{id:"E01",sets:0},{...custom,video:{id}},
      {id:"E02",youtube:"https://example.com"}].map(m=>({...raw,moves:[m]}))])
    assert.throws(()=>parseAgentRoutine(value));
});

test("File-based fallback on catalog moves does not wait for a voice pack",async()=>{
  const r={id:"r",name:"Mix",moves:[{id:"E01",hold:10,sets:1,rest:0}],useYoutubeInAuto:true};
  const app=client({initial:{stretchRoutines:[r]}});
  app.todayActions.choose("custom:r");
  app.document.hidden=false;
  await app.autoActions.startAuto();
  assert.equal(app.auto.awaitingSetup,false);
  assert.equal(app.auto.opening,null);
  assert.match(app.todayView(),/Use local guidance/);
  app.autoActions.exitAuto();
});

test("A safety pause prevents starting or saving a preview",async()=>{
  for (const initial of [{safetyAck:null},{events:[alertEvent]},{safetyAck:{version:1,mode:"tracking_only",ts:10}}]) {
    const app=client({initial});
    app.document.value=JSON.stringify(raw);
    app.settingsActions.openRestore();
    app.stretchActions.previewRoutine();
    assert.notEqual(app.ui.sheet?.title,"Import Routine Preview");
    await app.stretchActions.acceptRoutine("save");
    assert.equal(app.state.stretchRoutines.length,0);
    assert.ok(!app.practice.selection);
  }
});

test("Custom Auto never waits for a missing voice shard, video pauses on hide and local music resumes on timer-only move",async()=>{
  for(const useYoutubeInAuto of [false,true]) {
    const routine={...parseAgentRoutine(raw),id:"r",useYoutubeInAuto};
    const app=client({protocol:"https:",initial:{stretchRoutines:[routine]}});
    const commands=[],music=[];
    app.audio.setMusic=on=>music.push(on);
    app.document.querySelectorAll=s=>s.includes("iframe") ? [{contentWindow:{postMessage:(body,origin)=>{
      assert.equal(origin,"https://www.youtube-nocookie.com");
      commands.push(JSON.parse(body).func);
    }}}] : [];
    app.todayActions.choose("custom:r");
    app.document.hidden=false;
    assert.match(app.todayView(),/Against wall/);
    assert.doesNotMatch(app.todayView(),/<iframe|<b>long neck/);
    await app.autoActions.startAuto();
    app.syncAuto();
    assert.equal(!!app.auto.youtube,useYoutubeInAuto);
    assert.equal(app.auto.awaitingSetup,false);
    assert.equal(app.auto.opening,null);
    assert.equal(music.at(-1),!useYoutubeInAuto);
    app.document.hidden=true;
    app.syncAuto();
    assert.equal(app.auto.paused,true);
    app.document.hidden=false;
    app.autoActions.pauseAuto();
    assert.deepEqual(commands,useYoutubeInAuto ? ["pauseVideo","playVideo"] : []);
    app.autoActions.skipAuto();
    assert.equal(app.auto.phase,"active");
    assert.equal(app.auto.setupFailed,false);
    app.autoActions.skipAuto();
    app.syncAuto();
    assert.equal(app.auto.index,1);
    assert.equal(music.at(-1),true);
    assert.equal(app.auto.awaitingSetup,false);
    app.autoActions.exitAuto();
  }
});
