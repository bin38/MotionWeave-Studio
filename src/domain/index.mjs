import { editTracks, trackActions } from './tracks.mjs';
import { editTimeline, validateInterchangeTimeline } from './timeline.mjs';
import { editBoard } from './board.mjs';
import { runSkill } from './skills.mjs';

export { newProject, validateInterchangeTimeline } from './timeline.mjs';
export { installSkill, setSkills, skillCatalog } from './skills.mjs';
export { localChat } from './chat.mjs';

export function applyEdit(project, op) {
  if (trackActions.includes(op?.type)) return editTracks(project, op, validateInterchangeTimeline);
  if (op?.type === 'boardCard') {
    const { type, action, ...fields } = op;
    return editBoard(project, { ...fields, type: action });
  }
  return op?.type === 'runSkill' ? runSkill(project, op) : editTimeline(project, op);
}
export { authorCues } from './captions.mjs';

export {
  validateTrackStates,
  validateLinkGroups,
  assertUnlocked,
  trackEffects,
  removeOrphanLinks,
} from './tracks.mjs';
