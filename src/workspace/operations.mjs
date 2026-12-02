import { applyEdit } from '../domain/index.mjs';
import { editMarkers, changeRange } from './navigation.mjs';
import { changeSettings } from './settings.mjs';
export function applyStudioEdit(project, op) {
  if (op?.type === 'setMarker') return editMarkers(project, { ...op, op: op.id ? 'update' : 'add' });
  if (op?.type === 'removeMarker') return editMarkers(project, { ...op, op: 'remove' });
  if (op?.type === 'projectRange') return changeRange(project, op);
  if (op?.type === 'projectSettings') return changeSettings(project, op);
  return applyEdit(project, op);
}
