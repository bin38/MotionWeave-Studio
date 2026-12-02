import { editTimeline } from './timeline.mjs';
import { runSkill } from './skills.mjs';

export { newProject, validateInterchangeTimeline } from './timeline.mjs';
export { installSkill, setSkills, skillCatalog } from './skills.mjs';
export { localChat } from './chat.mjs';

export function applyEdit(project, op) {
  return op?.type === 'runSkill' ? runSkill(project, op) : editTimeline(project, op);
}
export { authorCues } from './captions.mjs';
