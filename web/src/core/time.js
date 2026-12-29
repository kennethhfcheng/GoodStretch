export function elapsedSeconds(value) {
  const parts = String(value || "0").split(":");
  if (parts.length > 3 || parts.some((s,i) => !/^\d+$/.test(s) || i && +s >= 60)) return NaN;
  return parts.reduce((n,p) => n * 60 + Number(p),0);
}

export function fitTime(seconds) {
  return seconds ? [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(n => String(n).padStart(2,"0")).join(":") : "";
}
