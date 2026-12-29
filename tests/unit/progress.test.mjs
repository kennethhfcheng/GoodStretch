import test from "node:test";
import assert from "node:assert/strict";
import { client, lift, session } from "./_harness.mjs";
import { aggregateDays } from "../../web/src/core/rules.js";
import * as rules from "../../web/src/core/rules.js";
import * as tools from "../../web/src/core/lift-tools.js";

const dayAgo = n=>rules.offsetDay(rules.localDay(),-n);
function dashboardWeek() {
  const row = (id,days,exercise,category,weightKg,more={})=>
    ({id,date:dayAgo(days),exercise,category,weightKg,reps:5,...more});
  const sets = [
    row("warm",6,"Back Squat","Legs",200,{type:"W"}),
    row("old",5,"Back Squat","Legs",200),
    row("edit",5,"Back Squat","Legs",80,{replaces:"old"}),
    row("match",4,"Tennis","Cardio",null,{seconds:2700,reps:null}),
    row("del",4,"Deadlift","Back",180),
    row("odd",3,"Custom <unknown>",undefined,20),
    row("press",3,"Flat Barbell Bench Press","Chest",60),
    row("pull",2,"Deadlift","Back",90),
    row("best",1,"Back Squat","Legs",100)
  ];
  const events = [
    {id:"remove",k:"delete",ref:"del",date:dayAgo(4)},
    {...session("squat"),date:dayAgo(5)},
    {...session("tennis"),date:dayAgo(2)},
    {id:"fit:metric:bw",k:"metric",src:"body",ref:"bodyweight",meta:{value:75,unit:"kg"},date:dayAgo(31)}
  ];
  const assessments = [
    {id:"a",date:dayAgo(6),backPain:0,trigger:"none",hipFlexor:{leftCm:0,rightCm:4}},
    {id:"b",date:dayAgo(5),backPain:null,hipFlexor:{leftCm:6,rightCm:null}},
    {id:"c",date:dayAgo(1),backPain:5,trigger:"rotation",hamstringDeg:{left:45,right:50}}
  ];
  return client({initial:{sets,events,assessments}});
}
test("4.1 synthetic week reconciles working sets, categories, ratios, edits, cardio and tombstones",()=>{
  const app = dashboardWeek(), {liftActions:a,ui} = app;
  a.analysis();
  for (const name of ["VOLUME","BREAKDOWN","LIFTS"]) assert.ok(ui.sheet.html.includes(name));
  a.analysisTab("BREAKDOWN");
  const html=ui.sheet.html;
  assert.match(html,/5 strength sets · Excludes marked warmups/);
  assert.ok(html.includes(dayAgo(6)+" – "+dayAgo(0)));
  assert.equal(html.match(/class="breakdownRow"/g).length,8);
  assert.doesNotMatch(html,/>Cardio<\/span>/);
  for (const [name,n] of Object.entries({Legs:2,Back:1,Chest:1,Unclassified:1})) {
    assert.ok(html.split(">"+name+"</span>")[1].split("</b>")[0].endsWith("<b>"+n));
  }
  assert.match(html,/Push:Pull 1:1/);
  assert.match(html,/Quad:Hinge 2:1/);
  app.state.sets.push({...lift("Plank"),date:dayAgo(10),category:"Abs"});
  app.refreshRecords();
  a.breakdownDays("30");
  assert.match(ui.sheet.html,/4\/6 sets classified/);
  assert.doesNotMatch(ui.sheet.html,/ratioPill/);
  a.breakdownDays("90");
  assert.ok(ui.sheet.html.includes(dayAgo(89)));
  for (const name of ["Bench","Press","Dips","Fly","Push-Up","Extension"]) assert.ok(rules.liftTags(name).includes("push"));
  for (const name of ["Row","Pull-Up","Chin-Up","Curls","Pulldown","Face Pull","Deadlift"]) assert.ok(rules.liftTags(name).includes("pull"));
});
test("4.1 big lifts use dated Brzycki sessions, fresh BW only, and actual recent PRs",()=>{
  const app=dashboardWeek(), {liftActions:a,ui}=app;
  a.analysisTab("LIFTS");
  assert.doesNotMatch(ui.sheet.html,/×BW|Tennis|<unknown>/);
  assert.equal(ui.sheet.html.match(/Δ30d/g).length,1);
  assert.match(ui.sheet.html,/112.5 kgs/);
  assert.match(ui.sheet.html,/100 kgs × 5/);
  assert.match(ui.sheet.html,/5RM PR/);
  app.state.events.find(e=>e.ref==="bodyweight").date=dayAgo(30);
  app.refreshRecords();
  a.analysisTab("LIFTS");
  assert.match(ui.sheet.html,/1\.50×BW/);
  a.prHistory("Back Squat");
  assert.match(app.liftView(),/data-action="historyDay"/);
  app.state.events.push({id:"undo",date:dayAgo(0),k:"delete",ref:"best"});
  app.refreshRecords();
  a.analysisTab("LIFTS");
  assert.doesNotMatch(ui.sheet.html,/Δ30d|5RM PR/);
});
test("4.1 calendar plots keep dates 1, 2 and 28 proportional, fixed bounds and long gaps blank",()=>{
  const app=client(), dates=[dayAgo(27),dayAgo(26),dayAgo(0)];
  const points=dates.map((d,i)=>[d,i]);
  const xs=html=>[...html.matchAll(/<circle cx="([\d.]+)"/g)].map(m=>+m[1]);
  for (const [chart,span] of [[app.graph(points,"all"),27],[app.graph(points,"1m"),29]]) {
    const [a,b,c]=xs(chart);
    assert.ok(Math.abs(b-a-246/span)<1e-6);
    assert.ok(Math.abs((c-b)/(b-a)-26)<1e-6);
    assert.equal(c,310);
  }
  app.state.assessments=dates.map((date,i)=>({date,backPain:i}));
  const trend=app.trend("Pain",a=>a.backPain,5);
  const [x,y,z]=xs(trend);
  assert.ok(Math.abs((z-y)/(y-x)-26)<1e-6);
  assert.match(trend,/<path d="M[\d. ]+L[\d. ]+M[\d. ]+"/);
  assert.equal(tools.checkInPath([[1,1,dayAgo(7)],[2,2,dayAgo(4)],[3,3,dayAgo(0)]]),"M1 1L2 2M3 3");
});
test("4.1 back ledger aligns loads, pain and qualifying recovery with aggregateDays eligibility",()=>{
  const app=dashboardWeek();
  app.state.sets.push({...lift("Back Squat"),date:dayAgo(24),id:"fit:old"});
  const days=aggregateDays(app.state.events,app.state.sets);
  const html=app.backLedger(days);
  assert.equal(days[dayAgo(24)].eligible,false);
  assert.equal(days[dayAgo(5)].axialKg,400);
  assert.equal(days[dayAgo(6)].axialKg,undefined);
  assert.equal(days[dayAgo(4)].tennis,45);
  assert.equal(days[dayAgo(4)].axialKg,undefined);
  assert.match(html,/1 of 3 eligible days/);
  assert.match(html,/0\/5 · none/);
  assert.match(html,/3\/5 · rotation/);
  assert.match(html,/Tennis min · 45/);
  assert.doesNotMatch(html,/null|NaN/);
  assert.match(html,/<path d="M[\d. ]+M[\d. ]+"/);
  const sparse = app.backLedger({});
  assert.match(sparse,/No eligible days/);
  assert.match(sparse,/viewBox="0 0 310 89"/);
  assert.doesNotMatch(sparse,/ledgerLegend.*<\/b> none|ledgerLegend.*Recovery<\/span>/);
});
test("4.1 symmetry requires three complete assessments, preserves zero and never borrows a missing side",()=>{
  const app=dashboardWeek();
  assert.match(app.benchmark(),/Mean lift · cm<\/b> · 2/);
  app.state.assessments.push({date:dayAgo(0),coreControl:{leftSec:10,rightSec:0},hamstringDeg:{right:90}});
  const html=app.benchmark();
  assert.match(html,/symList/);
  assert.match(html,/L 0<\/span><span>R 4/);
  assert.match(html,/L 45<\/span><span>R 50/);
  assert.match(html,/L 10<\/span><span>R 0/);
  assert.equal(html.match(/symBar lag/g).length,3);
  for (const n of [6,1,0]) assert.ok(html.includes(dayAgo(n)));
});
test("4.1 Mon–Sun pillars count days once and Ski counts sessions through seven days after trip",()=>{
  const app=client(), monday="2026-12-21", today="2026-12-27";
  const rows=[...Array(2)].map((_,i)=>({...lift("Back Squat"),id:"l"+i,date:monday}));
  const events=["posture","posture","ski","ski","lb","recovery"].map((src,i)=>
    ({id:"s"+i,k:"session",src,ref:"squat",date:i===5 ? today : monday}));
  const days=aggregateDays(events,[...rows,{...lift("Deadlift"),date:today,warmup:true},
    {...lift("Bench"),date:"2026-12-20"},{...lift("Press"),date:"2026-12-28"},
    {id:"c",date:today,seconds:30,exercise:"Tennis"}]);
  const bars=()=>app.pillars(days,monday,today);
  assert.equal(bars().match(/pillarCard/g).length,4);
  assert.equal(bars().match(/pillarSeg on/g).length,5);
  for (const [name,score] of [["Lift","1/3"],["Cardio","1/2"],["Mobility","2/5"],["Desk","1/4"]])
    assert.ok(bars().includes(name+"</b><span>"+score));
  app.state.skiDate="2026-12-29";
  assert.doesNotMatch(bars(),/Ski/);
  app.state.sportPacks.ski=true;
  assert.match(bars(),/Ski · 2d<\/b><span>2 sessions/);
  assert.equal(bars().split("Ski · 2d")[1].match(/pillarSeg on/g).length,1);
  for (const day of [today,"2026-12-20"]) {
    app.state.skiDate=day;
    assert.match(bars(),/Ski · Après/);
  }
  app.state.skiDate="2026-12-19";
  assert.match(bars(),/Desk/);
});
test("4.1 TRACK updates %1RM on input and step, ghost bars use previous day's best working volume",()=>{
  const sets = [[1,100,false],[1,200,true],[1,40,false],[0,50,false],[0,80,true]].map(([d,w,warmup],i)=>
    ({...lift("Deadlift"),date:dayAgo(d),reps:1,weightKg:w,id:String(i),warmup}));
  const app=client({initial:{sets,weightStep:1}}), a=app.liftActions;
  a.openExercise("Deadlift");
  const html=app.liftView();
  assert.equal(html.match(/class="rmTick"/g).length,3);
  assert.equal(html.match(/class="ghostFill"/g).length,1);
  assert.match(html,/ghostFill" style="width:50%"/);
  const meter={}, field={dataset:{lift:"weight"},value:"82"};
  app.document.querySelector=s=>s===".rmMeter" ? meter : s.includes("data-lift") ? field : null;
  app.readLiftField(field);
  assert.match(meter.innerHTML,/<span>82% e1RM<\/span><span>Heavy<\/span>/);
  field.value="100";
  app.readLiftField(field);
  a.step("weight:1");
  assert.match(meter.innerHTML,/101% e1RM.*PR Zone ★/);
  a.goDay(dayAgo(1));
  a.openExercise("Deadlift");
  assert.doesNotMatch(app.liftView(),/ghostFill/);
  a.openExercise("Back Squat");
  assert.doesNotMatch(app.liftView(),/rmMeter/);
});
