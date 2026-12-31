const aliases = {
  rdl:"romaniandeadlift",ohp:"overheadpress",bp:"benchpress",dl:"deadlift",sq:"squat",
  db:"dumbbell",bb:"barbell",pullup:"chinup",chinup:"pullup",latpulldown:"pullup pulldown",
  pigeon:"hip glute", "9090":"hip",hipflexor:"iliopsoas",thoracic:"openbook",
  hamstring:"rdl romaniandeadlift",glute:"hip",calf:"ankle",neck:"chintuck",shoulder:"scapular overheadpress"
};
const compact = s=>s.toLowerCase().replace(/[\s\-/]/g,"");
export function matchesExercise(query,...fields) {
  const q = compact(query), text = fields.filter(Boolean).map(compact).join(" ");
  if (text.includes(q)) return true;
  if (Object.hasOwn(aliases,q)) return aliases[q].split(" ").some(word=>text.includes(word));
  return query.trim().toLowerCase().split(/\s+/).every(word=>text.includes(compact(word)) ||
    Object.hasOwn(aliases,word) && text.includes(compact(aliases[word])));
}
