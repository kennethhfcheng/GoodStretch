import test from "node:test";
import assert from "node:assert/strict";
import { read } from "./_fixtures.mjs";
import { client } from "./_harness.mjs";

test("ISS-07 visible Undo stays inside the Body dialog across redraws and refreshes both tabs",async()=>{
  assert.match(read("web/styles.css"),/dialog:has\(\[data-action="bodyTab"\]\) #toast\s*\{\s*position: static/);
  const toast = {hidden:true,style:{}};
  const dialog = {
    style:{},classList:{remove(){},toggle(){}},addEventListener(){},
    append(el){el.parent=this;},showModal(){this.open=true;},close(){this.open=false;},
    querySelector(s){return s==='[data-action="bodyTab"]' ? {} : null;}
  };
  const doc = {
    addEventListener(){},querySelectorAll(){return [];},body:{append:dialog.append},
    querySelector(s){return ({dialog,"#toast":toast,"#bodyweight":{value:"78.9"},"#bodyfat":{value:""}})[s];}
  };
  const app = client({doc,realSheets:true});
  for (const tab of ["HISTORY","GRAPH"]) {
    app.liftActions.body();
    await app.liftActions.saveBody(null,{});
    toast.hidden = false;
    app.liftActions.bodyTab(tab);
    assert.equal(toast.parent,dialog);
    assert.match(dialog.innerHTML,/78\.9/);
    await app.ui.undo();
    assert.doesNotMatch(dialog.innerHTML,/78\.9/);
    app.closeSheet();
    assert.equal(toast.parent,doc.body);
  }
});

test("ISS-15 and ISS-16 packaged text is LF and the built HTML stays within budget",()=>{
  for (const [source,asset] of [["assets/icons/logo.svg","icons/logo.svg"],["web/manifest.json","manifest.json"],
    ["assets/motion/LICENSES.txt","motion/LICENSES.txt"]]) {
    assert.equal(read("dist/"+asset),read(source).replaceAll("\r\n","\n"));
    assert.doesNotMatch(read("dist/"+asset),/\r/);
  }
  const bytes = Buffer.byteLength(read("dist/index.html"));
  assert.ok(bytes > 0 && bytes < 300000);
});

test("ISS-21 all validation and storage errors have Traditional Chinese messages",()=>{
  const {strings} = JSON.parse(read("web/data/locales/zh-Hant.json"));
  for (const file of ["backup","db","store","lift-tools"]) {
    for (const [,key] of read("web/src/core/"+file+".js").matchAll(/(?:Range)?Error\("([^"]+)"/g))
      assert.match(strings[key],/\p{Script=Han}/u,key);
  }
});

test("ISS-23 bright action, teal and emerald text pass AA on cards, page and tinted backgrounds",()=>{
  const css = read("web/styles.css");
  const rgb = hex => hex.match(/../g).map(x=>parseInt(x,16));
  const luminance = channels => channels.reduce((sum,n,i)=>{
    const c = n/255;
    return sum+[.2126,.7152,.0722][i]*(c<=.04045 ? c/12.92 : ((c+.055)/1.055)**2.4);
  },0);
  const [r,g,b,alpha] = css.match(/--teal-soft: rgba\(([^)]+)/)[1].split(",").map(Number);
  const pill = rgb(css.match(/\.deltaPill\.up\s*\{\s*background: #([0-9a-f]{8});/i)[1]);
  for (const key of ["teal","action","emerald"]) {
    const [,hex] = css.match(new RegExp("--"+key+": #([0-9a-f]{6});","i"));
    for (const bg of [rgb("ffffff"),rgb("f4f6f9")]) {
      const opacity = key==="emerald" ? pill[3]/255 : alpha;
      const foreground = key==="emerald" ? pill : [r,g,b];
      const tint = bg.map((n,i)=>Math.round(n*(1-opacity)+foreground[i]*opacity));
      for (const surface of [bg,tint]) assert.ok((luminance(surface)+.05)/(luminance(rgb(hex))+.05)>=4.5,hex);
    }
  }
});

test("ISS-21 restore errors reach the live toast in Traditional Chinese",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const toast = {style:{}};
  let click;
  const dialog = {open:true,append(){},addEventListener(){},querySelector:()=>({value:"bad JSON"})};
  const doc = {addEventListener(type,fn){if (type==="click") click=fn;},querySelector(s){return s==="dialog" ? dialog : toast;}};
  client({initial:{lang:"zh-Hant"},doc});
  await click({target:{closest:()=>({dataset:{action:"applyRestore"}})}});
  assert.equal(toast.innerHTML,"備份的 JSON 格式無效");
});
