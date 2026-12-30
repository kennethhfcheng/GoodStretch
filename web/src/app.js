import { t } from "./core/i18n.js";
import {
  buildRepMaxTable, buildWarmupRamp, calendarX, checkInPath, downsampleSeries,
  formatShortDate, smoothSvgPath, solvePlates
} from "./core/lift-tools.js";
import { boot, bootStage, showStorageWarning } from "./shell.js";

// Keep the original browser helpers available to integrations. Internal callers use imports.
Object.assign(window, {
  buildRepMaxTable, buildWarmupRamp, calendarX, checkInPath, downsampleSeries,
  formatShortDate, smoothSvgPath, solvePlates
});

function reportBootFailure(detail) {
  if (!document.querySelector(".bootShell")) return;
  showStorageWarning(t("Unable to open local data · ") + detail);
}
window.addEventListener("error", e => reportBootFailure(e.message || String(e.error || "Script error")));
window.addEventListener("unhandledrejection", e => reportBootFailure(e.reason?.message || String(e.reason || "Unhandled error")));
const bootWatchdog = setTimeout(() => reportBootFailure(`Boot stalled at ${bootStage}`), 6000);

boot()
  .then(() => clearTimeout(bootWatchdog))
  .catch(err => {
    clearTimeout(bootWatchdog);
    showStorageWarning(t("Unable to open local data · ") + (err?.message || String(err)));
  });
