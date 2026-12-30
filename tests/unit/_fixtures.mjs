import { readFileSync } from "node:fs";

export const read = path => readFileSync(new URL("../../"+path,import.meta.url),"utf8");
export const data = JSON.parse(read("web/data/exercises.json"));
data.coaching = JSON.parse(read("web/data/coaching.json"));
// Match the first inline script, before any module imports the catalog.
globalThis.APP_DATA = data;
