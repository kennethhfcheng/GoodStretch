const aliases = {
  rdl:"romaniandeadlift",ohp:"overheadpress",bp:"benchpress",dl:"deadlift",sq:"squat",
  db:"dumbbell",bb:"barbell",pullup:"chinup",chinup:"pullup",latpulldown:"pullup pulldown",
  pigeon:"hip glute", "9090":"hip",hipflexor:"iliopsoas",thoracic:"openbook",
  hamstring:"rdl romaniandeadlift",glute:"hip",calf:"ankle",neck:"chintuck",shoulder:"scapular overheadpress"
};
const compact = s=>s.toLowerCase().replace(/[\s\-/]/g,"");
export function matchesExercise(query,...fields) {
  const text = fields.filter(Boolean).map(compact).join(" ");
  const matches = word=>{
    const q=compact(word);
    return text.includes(q) || Object.hasOwn(aliases,q) && aliases[q].split(" ").some(x=>text.includes(x));
  };
  return matches(query) || query.trim().split(/\s+/).every(matches);
}
