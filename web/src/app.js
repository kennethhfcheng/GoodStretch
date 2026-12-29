import { t } from "./core/i18n.js";
import {
  buildRepMaxTable, buildWarmupRamp, calendarX, checkInPath, downsampleSeries,
  formatShortDate, smoothSvgPath, solvePlates
} from "./core/lift-tools.js";
import { boot, showStorageWarning } from "./shell.js";

// Keep the original browser helpers available to integrations. Internal callers use imports.
Object.assign(window, {
  buildRepMaxTable, buildWarmupRamp, calendarX, checkInPath, downsampleSeries,
  formatShortDate, smoothSvgPath, solvePlates
});

boot().catch(err => showStorageWarning(t("Unable to open local data · ")+err.message));
