import test from "node:test";
import assert from "node:assert/strict";
import {client,alertEvent,lift,memoryIDB,recoveryStorage,tabs} from "./_harness.mjs";
import {migrateV2} from "../../web/src/core/model.js";
import {parseAgentRoutine,parseYoutube,timedMove,validMove} from "../../web/src/core/stretch-builder.js";
import {MAX_BACKUP_BYTES,parseBackup,serializeBackup} from "../../web/src/core/backup.js";
import {prescription} from "../../web/src/core/prescription.js";

const id="Abc-def_109";
const custom={name:"Against wall",cue:"<b>long neck</b>",bilateral:true,youtube:id};
const raw={schema:"goodstretch.routine.v1",name:"辦公室",useYoutubeInAuto:true,moves:[
  custom,{name:"Timer only"},{id:"E06",video:{url:"https://youtu.be/"+id+"?t=45s",end:90,title:"Demo",channel:"Trainer"}}
]};
const restored=r=>parseBackup(serializeBackup({stretchRoutines:[r]})).state.stretchRoutines[0];

test("Android shares portable routine JSON, with paste-only import and JSON fallback",async()=>{
  const location=new URL("https://appassets.androidplatform.net/assets/index.html");
  const initial={stretchRoutines:[{...parseAgentRoutine(raw),id:"r",useYoutubeInAuto:true}]};
  for (const result of [true,false,undefined]) {
    const shares=[];
    const native=result===undefined ? undefined : {shareText:(name,body)=>{shares.push([name,body]);return result;}};
    const app=client({native,location,initial});
    app.stretchActions.importRoutine();
    if (native) assert.doesNotMatch(app.ui.sheet.html,/pickRoutine/);
    assert.match(app.ui.sheet.html,/routineJson/);
    await app.stretchActions.shareRoutine("r");
    if (native) {
      assert.equal(shares[0][0],raw.name+".json");
      assert.deepEqual(parseAgentRoutine(shares[0][1]),parseAgentRoutine(raw));
      assert.doesNotMatch(shares[0][1],/appassets.androidplatform.net|#routine=|useYoutubeInAuto/);
    }
    if (!result) {
      assert.match(app.ui.sheet.html,/goodstretch.routine.v1/);
      assert.doesNotMatch(app.ui.sheet.html,/appassets.androidplatform.net|#routine=/);
    }
  }
});

test("Editing video links preserves visible times, respects URL overrides, and permits removal",async()=>{
  const video={id,start:5,end:25,title:"Demo",channel:"Coach"};
  const routine={id:"r",name:"Desk",moves:[{id:"E01",hold:15,rest:0,sets:1,video}]};
  const other="QdkE6Tdgpvk";
  for (const [changes,expected] of [
    [{link:"https://youtu.be/"+id},video],
    [{link:other},{id:other,start:5,end:25}],
    [{link:"https://youtu.be/"+id+"?t=7&end=20"},{...video,start:7,end:20}],
    [{start:"0",end:"",link:other},{id:other,start:0}],
    [{start:"0",link:""},undefined]
  ]) {
    const app=client({initial:{stretchRoutines:[routine]}});
    const nodes={"input:invalid":null,"#stretchName":{value:"Desk"},"#stretchRows":{}};
    app.document.querySelector=selector=>Object.hasOwn(nodes,selector) ? nodes[selector] : app.document;
    app.stretchActions.editStretch("r");
    assert.match(nodes["#stretchRows"].innerHTML,/data-field="start" value="5".*data-field="end" value="25"/s);
    for (const [field,value] of Object.entries(changes))
      app.document.dispatchEvent({type:"input",target:{dataset:{step:"0",field},value,matches:()=>false}});
    await app.stretchActions.saveStretch();
    assert.deepEqual(app.state.stretchRoutines[0].moves[0].video,expected);
  }
});

test("Cold links wait for the daily stiffness check and honor a resulting pause",async()=>{
  for (const score of [0,5]) {
    const token=Buffer.from(JSON.stringify(raw)).toString("base64url");
    const location=new URL("https://example.org/#routine="+token);
    const win={addEventListener(){},matchMedia:()=>({addEventListener(){}}),
      history:{replaceState:()=>{location.hash="";}}};
    const indexedDB=memoryIDB({...migrateV2(),safetyAck:{version:1,mode:"full",ts:1},lastWelcomeDate:"2000-01-01"});
    const app=client({location,win,indexedDB,storage:recoveryStorage()});
    Object.defineProperty(app.document,"open",{get:()=>!!app.ui.sheet});
    await app.boot();
    assert.match(app.ui.sheet.html,/dailyWelcome/);
    assert.ok(location.hash);
    await app.saveWelcome(score);
    app.ui.sheet=null;
    app.document.dispatchEvent({type:"close"});
    if (score===5) {
      assert.equal(app.canChooseSessions(),false);
      assert.equal(app.ui.sheet,null);
    } else {
      assert.equal(app.ui.sheet.title,"Import Routine Preview");
      assert.equal(location.hash,"");
    }
  }
});

test("The routine size guard rechecks a stale preview against durable sets and events",async()=>{
  const {a,b,db}=await tabs();
  b.state.safetyAck={version:1,mode:"full",ts:1};
  await b.savePrefs("safetyAck");
  b.document.value=JSON.stringify({...raw,moves:Array(10).fill({...custom,cue:"字".repeat(450)})});
  b.stretchActions.previewRoutine();
  assert.equal(b.ui.sheet.title,"Import Routine Preview");
  // Neither store alone reaches the limit. The combined durable snapshot
  // still fits until the other tab tries to save its imported routine.
  const padding="a".repeat(MAX_BACKUP_BYTES/2-4000);
  await a.record([{id:"event",date:a.day,k:"habit",meta:{padding}}],[{...lift("Press"),notes:padding}]);
  assert.equal(b.state.sets.length,0);
  assert.ok(Buffer.byteLength(serializeBackup(await db.read()))<MAX_BACKUP_BYTES);
  await assert.rejects(b.stretchActions.acceptRoutine("save"),{name:"BackupSize"});
  assert.deepEqual(b.state.stretchRoutines,[]);
  const saved=await db.read();
  assert.equal(saved.sets.length,1);
  assert.equal(saved.events.length,1);
  assert.deepEqual(saved.stretchRoutines,[]);
  assert.equal(b.ui.warnings.length,0);
});

test("Auto prepares the first unchecked move, even when a checked move is being viewed",async()=>{
  for(const [moves,useYoutubeInAuto,wantVoice,wantMusic] of [
    [[{id:"E01"},{id:"E06"}],false,"E06",true],
    [[{name:"Timer"},{id:"E06"}],true,undefined,false],
    [[{id:"E01"},{name:"Timer"}],true,undefined,true]
  ]) {
    const routine={...parseAgentRoutine({name:"Desk",moves}),id:"r",useYoutubeInAuto};
    const app=client({initial:{stretchRoutines:[routine]}});
    app.todayActions.choose("custom:r");
    await app.todayActions.done();
    app.state.positions["custom:r"]=0;
    assert.deepEqual(app.activeSession().checked,[true,false]);
    assert.equal(app.activeSession().index,0);
    const voices=[],music=[];
    app.audio.prepare=(_,code)=>voices.push(code);
    app.audio.prepareMusic=()=>music.push(true);
    app.document.hidden=false;
    await app.autoActions.startAuto();
    assert.equal(app.auto.index,1);
    assert.equal(voices[0],wantVoice);
    assert.equal(!!music.length,wantMusic);
    app.autoActions.exitAuto();
  }
});

test("Custom moves use shared cues for breathing, sides, rest and sets without requesting exercise audio",async()=>{
  const r={...parseAgentRoutine({name:"Desk",moves:[{...custom,sets:2}]}),id:"r"};
  const app=client({initial:{stretchRoutines:[r],zenMusic:false}});
  const cues=[],prepared=[];
  app.audio.prepare=(_,code)=>prepared.push(code);
  app.audio.pack=async (_,keys=[])=>{cues.push(...keys);return null;};
  app.todayActions.choose("custom:r");
  app.document.hidden=false;
  await app.autoActions.startAuto();
  assert.equal(app.auto.opening,null);
  const advance=async()=>{
    app.auto.deadline=Date.now();
    app.syncAuto();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(app.auto.setupFailed,false);
    assert.equal(app.auto.paused,false);
  };
  await advance();
  assert.equal(app.auto.opening,"begin_left");
  app.auto.deadline=Date.now()+15000;
  app.syncAuto();
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(cues.some(k=>k.startsWith("halfway_")));
  for (const key of ["switch_sides","switch_right","rest_15",["set_2_2","begin_left"]]) {
    await advance();
    assert.deepEqual(app.auto.opening,key);
  }
  assert.deepEqual(prepared,[]);
  assert.ok(!cues.some(k=>/^(setup|form)_/.test(k)));
  app.autoActions.exitAuto();
});

test("Only recognized YouTube hosts, paths, IDs and bounded timestamps become canonical video fields",()=>{
  assert.deepEqual(parseYoutube(id),{id});
  for (const prefix of ["https://youtu.be/","https://youtube.com/shorts/","https://www.youtube.com/embed/",
    "https://www.youtube-nocookie.com/embed/","youtube.com/embed/"]) {
    assert.deepEqual(parseYoutube(prefix+id+"?t=1m30s&end=120"),{id,start:90,end:120});
    if (prefix.endsWith("/embed/") || prefix.endsWith("/shorts/"))
      assert.deepEqual(parseYoutube(prefix+id+"/?t=45"),{id,start:45});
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
    assert.equal(app.auto.opening,useYoutubeInAuto ? null : "begin_left");
    assert.equal(app.auto.setupFailed,false);
    app.autoActions.skipAuto();
    app.syncAuto();
    assert.equal(app.auto.index,1);
    assert.equal(music.at(-1),true);
    assert.equal(app.auto.awaitingSetup,false);
    app.autoActions.skipAuto();
    assert.equal(app.auto.opening,"begin");
    app.autoActions.exitAuto();
  }
});
