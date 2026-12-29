import test from "node:test";
import assert from "node:assert/strict";
import { client } from "./_harness.mjs";
import { createNativeBridge } from "../../web/src/io/native.js";

test("v4 native timer generations, alarm-clock mode, cancellation and no second hidden alarm",async()=>{
  const calls=[];
  const app=client({initial:{alarmClock:true},native:{
    scheduleTimer:(kind,gen,end,alarm)=>calls.push(["start",kind,gen,alarm]),
    cancelTimer:(kind,gen)=>calls.push(["cancel",kind,gen]),
    timerStatus:()=>({available:true,notifications:true,hold:null}),
    haptic:type=>calls.push([type])
  }});
  await app.todayActions.timer(10,{id:"timer"});
  await app.startTimer("rest",90);
  await app.liftActions.adjust("30");
  await app.liftActions.adjust("-30");
  await app.liftActions.adjust("0");
  app.state.timer.endsAt=Date.now()-1;
  app.tickTimers();
  assert.deepEqual(calls,[["start","hold",1,false],["start","rest",1,true],["cancel","rest",1],
    ["start","rest",2,true],["cancel","rest",2],["start","rest",3,true],["cancel","rest",3],["cancel","hold",1]]);
  assert.equal(app.state.timer,null);
  assert.equal(app.state.rest,null);
});

test("V4A5 expiry always cancels the native slot and alerts once only for an unfired timer",async()=>{
  for (const pending of [true,false]) {
    const calls=[];
    const app=client({native:{timerStatus:()=>({notifications:true,rest:pending?{generation:7}:null}),
      cancelTimer:(...x)=>calls.push(x),haptic:x=>calls.push(x)}});
    app.state.rest={endsAt:0,gen:7,native:true};
    app.tickTimers(); app.tickTimers();
    assert.deepEqual(calls,pending?[["rest",7],"done"]:[["rest",7]]);
    await app.restore(app.state);
    assert.deepEqual(calls.slice(-2),[["rest",0],["hold",0]]);
  }
});
test("V4A5 AndroidX uses the atomic cancellation reply instead of its cached schedule",()=>{
  for (const fired of [true,false]) {
    const calls=[], port={postMessage(text){
      const {method,args}=JSON.parse(text);
      if (method==="haptic") calls.push(args[0]);
      if (method==="timerStatus") this.onmessage({data:JSON.stringify({notifications:true,hold:{generation:7}})});
      if (method==="cancelTimer") {
        assert.deepEqual(args,["hold",7,true]);
        this.onmessage({data:JSON.stringify({expiry:{key:"hold7",notifications:true,hold:fired?null:{generation:7}}})});
      }
    }};
    const app=client({port});
    app.state.timer={endsAt:0,gen:7,native:true};
    app.tickTimers(); app.tickTimers();
    assert.deepEqual(calls,fired?[]:["done"]);
  }
});

test("Web Wake Lock fallback acquires, releases, and re-acquires on visibilitychange when non-Android",async()=>{
  const listeners={};
  const sentinels=[];
  let pendingResolve;
  const doc={hidden:false,addEventListener:(ev,fn)=>{ listeners[ev]=fn; }};
  const win={
    top:null,
    document:doc,
    navigator:{
      wakeLock:{
        request(kind){
          assert.equal(kind,"screen");
          return new Promise(resolve=>{
            pendingResolve=()=>{
              const s={released:false,async release(){ this.released=true; }};
              sentinels.push(s);
              resolve(s);
            };
          });
        }
      }
    }
  };
  win.top=win;
  const bridge = createNativeBridge(win);

  // Race: request then immediately cancel before promise settles -> sentinel releases on arrival
  bridge.setKeepScreenOn(true);
  bridge.setKeepScreenOn(false);
  pendingResolve();
  await new Promise(r=>setTimeout(r,0));
  assert.equal(sentinels.length,1);
  assert.equal(sentinels[0].released,true);

  // Normal acquire, hide/re-acquire on visible, then release
  bridge.setKeepScreenOn(true);
  pendingResolve();
  await new Promise(r=>setTimeout(r,0));
  assert.equal(sentinels.length,2);
  assert.equal(sentinels[1].released,false);
  sentinels[1].released=true;
  doc.hidden=false;
  listeners.visibilitychange();
  pendingResolve();
  await new Promise(r=>setTimeout(r,0));
  assert.equal(sentinels.length,3);
  assert.equal(sentinels[2].released,false);
  bridge.setKeepScreenOn(false);
  await new Promise(r=>setTimeout(r,0));
  assert.equal(sentinels[2].released,true);
});
