import { localDay } from "./rules.js";

// Live bindings keep readers on the current snapshot after a restore or tab refresh.
export let state, live, db;
export function useDatabase(database) { db = database; }
export function replaceState(snapshot, records) {
  state = snapshot;
  live = records;
}

export function setLive(records) { live = records; }

export const navigation = { page: "Today", selectedDate: localDay() };
export const practice = { selection: null, matMode: false, activeSide: "L" };

// The shell supplies these callbacks before boot so lower layers never import it.
export const effects = {};
