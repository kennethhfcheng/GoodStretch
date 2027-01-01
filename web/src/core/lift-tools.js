export const plateSizes = [25,20,15,10,5,2.5,1.25,.5];
export const standardPlates=Object.fromEntries(plateSizes.map(kg=>[kg,kg===.5 ? 0 : 99]));
export const setTags = {dropset:"Drop",failure:"Fail",amrap:"AMRAP"};
export const validRpe = n => Number.isFinite(n) && n>=6 && n<=10 && Number.isInteger(n*2);

// All loads are kilograms. Quantize once to grams, then count complete pairs.
export function solvePlates(targetKg, opts = {}) {
  const standard = plateSizes.slice(0,-1);
  const colors = ["#dc2626","#2563eb","#eab308","#16a34a","#f4f4f5","#52525b","#9ca3af"];
  const barKg = Number(opts.barKg ?? 20);
  targetKg = Number(targetKg);
  if (![targetKg,barKg].every(n => Number.isFinite(n) && n >= 0 && n <= 10000))
    throw RangeError("Expected a load between 0 and 10000 kg");
  const inventory = opts.available ?? standard;
  const pairs = new Map();
  for (const item of Array.isArray(inventory) ? inventory : Object.entries(inventory)) {
    const [kg,count] = Array.isArray(item) ? item :
      typeof item === "object" && item ? [item.kg,item.pairs ?? item.count] : [item];
    const grams = Math.round(Number(kg)*1000), limit = Number(count ?? Infinity);
    if (!(grams > 0 && grams <= 5000000 && limit > 0)) continue;
    pairs.set(grams,(pairs.get(grams) || 0)+Math.floor(limit));
  }
  const target = Math.max(0,(targetKg-barKg)*500);
  // For nearest-load displays, any solution beyond twice the requested plates
  // is farther away than the empty bar. Warmup ramps still round down.
  const capacity = Math.floor((opts.nearest ? Math.min(target*2,(10000-barKg)*500) : target)+1e-8);
  const sizes = [...pairs.keys()].filter(g => g <= capacity).sort((a,b) => b-a);
  const gcd = (a,b) => b ? gcd(b,a%b) : a;
  const unit = sizes.reduce(gcd,0) || 1;
  const goal = Math.floor(capacity/unit);
  // Bounded knapsack. A greedy choice can strand a smaller pair (e.g. 15 vs 2 x 10).
  const best = new Map([[0,{n:0}]]);
  for (const grams of sizes) {
    const step = grams/unit;
    let left = Math.min(pairs.get(grams),Math.floor(goal/step));
    for (let group = 1; left; group *= 2) {
      const count = Math.min(left,group);
      left -= count;
      for (const [load,prev] of [...best]) {
        const sum = load+count*step, n = prev.n+count;
        if (sum <= goal && n < (best.get(sum)?.n ?? Infinity)) best.set(sum,{n,grams,count,prev});
      }
    }
    if (!opts.nearest && best.get(goal)?.n === Math.ceil(goal/(sizes[0]/unit))) break;
  }
  let load = 0;
  let error=Infinity;
  for (const k of best.keys()) {
    const delta=Math.abs(k*unit-target);
    if (delta<error || delta===error && k<load) { load=k; error=delta; }
  }
  const counts = new Map();
  for (let node = best.get(load); node.n; node = node.prev)
    counts.set(node.grams,(counts.get(node.grams) || 0)+node.count);
  const perSide = sizes.filter(g => counts.has(g)).map(g => ({
    kg:g/1000,count:counts.get(g),color:colors[standard.indexOf(g/1000)] || "#9ca3af"
  }));
  const achievableKg = +(barKg+2*load*unit/1000).toFixed(6);
  const remainderKg = +(targetKg-achievableKg).toFixed(6);
  return {exact:remainderKg === 0,targetKg,achievableKg,barKg,perSide,remainderKg};
}

export function buildWarmupRamp(workKg, workReps = 5, opts = {}) {
  const bar = Number(opts.barKg ?? 20), ramp = [];
  if (!(workKg > bar)) return ramp;
  const reps = Math.max(1,Math.min(8,Math.round(workReps) || 5));
  const stages = [[bar,10],[workKg*.6,reps],[workKg*.8,Math.min(3,reps)]];
  if (workKg >= 150) stages.push([workKg*.9,1]);
  for (const [goal,n] of stages) {
    const weightKg = solvePlates(goal,opts).achievableKg;
    if (weightKg > 0 && weightKg < workKg && weightKg > (ramp.at(-1)?.weightKg ?? -1))
      ramp.push({weightKg,reps:n,warmup:true});
  }
  // A short jump above the bar can round both percentage steps down to the bar.
  if (ramp.length < 2 && workKg > bar) {
    const weightKg = solvePlates(workKg-.001,opts).achievableKg;
    if (weightKg > (ramp.at(-1)?.weightKg ?? bar) && weightKg < workKg) ramp.push({weightKg,reps,warmup:true});
  }
  return ramp;
}

export function buildRepMaxTable(e1rmKg) {
  if (!(Number.isFinite(e1rmKg) && e1rmKg > 0)) return {reps:[],percentages:[]};
  const kg = fraction => Math.round(e1rmKg*fraction*10)/10;
  return {
    reps:Array.from({length:12},(_,i) => ({reps:i+1,kg:kg((36-i)/36)})),
    percentages:[60,70,75,80,85,90,95].map(percent => ({percent,kg:kg(percent/100)}))
  };
}

export function downsampleSeries(points, maxPoints = 96) {
  const n = points.length, limit = Math.max(2,Math.floor(maxPoints) || 2);
  if (n <= limit) return points.slice();
  if (limit < 4) return [points[0],points[n-1]];
  const value = p => typeof p === "number" ? p : p.y ?? p.value ?? p[1] ?? p.weightKg;
  const buckets = Math.floor(limit/4), out = [];
  for (let b = 0; b < buckets; b++) {
    const first = Math.floor(b*n/buckets), end = Math.floor((b+1)*n/buckets);
    let lo = first, hi = first;
    let min = value(points[lo]), max = min;
    for (let i = lo+1; i < end; i++) {
      const v = value(points[i]);
      if (v < min) { min = v; lo = i; }
      if (v > max) { max = v; hi = i; }
    }
    out.push(points[first]);
    const a = Math.min(lo,hi), z = Math.max(lo,hi);
    if (a > first && a < end-1) out.push(points[a]);
    if (z !== a && z > first && z < end-1) out.push(points[z]);
    out.push(points[end-1]);
  }
  return out;
}

export function smoothSvgPath(xy, minY = -Infinity, maxY = Infinity) {
  const clamp = y => Math.max(minY,Math.min(maxY,y));
  const points = xy.map(p => [p.x ?? p[0],clamp(p.y ?? p[1])]).filter(p => p.every(Number.isFinite));
  if (!points.length) return "";
  const slopes = points.slice(1).map(([x,y],i) => {
    const dx = x-points[i][0];
    return dx ? (y-points[i][1])/dx : 0;
  });
  // Harmonic means preserve monotonicity. At extrema and duplicate x values the tangent is flat.
  const tangent = i => {
    const a = slopes[i-1] ?? slopes[i], b = slopes[i] ?? a;
    return a*b > 0 ? 2*a*b/(a+b) : 0;
  };
  let path = "M"+points[0].join(" ");
  for (let i = 1; i < points.length; i++) {
    const [x,y] = points[i-1], [u,v] = points[i], dx = (u-x)/3;
    path += " C"+[x+dx,clamp(y+dx*tangent(i-1)),u-dx,clamp(v-dx*tangent(i)),u,v].join(" ");
  }
  return path;
}

export function calendarX(day,start,end,left,width) {
  const a = Date.parse(start), span = Date.parse(end)-a;
  return left+width*(span ? (Date.parse(day)-a)/span : .5);
}

export function checkInPath(points) {
  return points.map(([x,y,date],i) =>
    (!i || Date.parse(date)-Date.parse(points[i-1][2])>3*86400000 ? "M" : "L")+x+" "+y).join("");
}

export function formatShortDate(iso) {
  const day = String(iso).slice(0,10);
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0,10) !== day) return "";
  return "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")[+day.slice(5,7)-1]+" "+Number(day.slice(8));
}

export function recoveryPath(points) {
  const connected = i => i>0 && i<points.length &&
    Date.parse(points[i][2])-Date.parse(points[i-1][2])<=3*86400000;
  return points.map(([x,y,date],i) => {
    const prev = points[i-1];
    if (!connected(i)) return "M"+x+" "+y;
    if (!connected(i-1) && !connected(i+1)) return "L"+x+" "+y;
    const mid = (prev[0]+x)/2;
    return "C"+mid+" "+prev[1]+" "+mid+" "+y+" "+x+" "+y;
  }).join("");
}
