import { editBoard } from '../domain/board.mjs';
import { fail } from '../store.mjs';

// Only the pinned catalog's inferred narrative intervals are recognized.
// A missing boundary or an unlabelled interval cannot become an invented shot.
export function readNarrativeStages(timeline) {
  const rows = timeline?.narrativeStages;
  if (!Array.isArray(rows) || !rows.length || rows.length > 300) return null;
  const stages = [];
  let previous = 0;
  for (const s of rows) {
    if (
      !s ||
      s.status !== 'inferred' ||
      typeof s.label !== 'string' ||
      !s.label.trim() ||
      s.label.length > 100 ||
      /[\u0000-\u001f\u007f]/.test(s.label) ||
      !Number.isFinite(s.start) ||
      !Number.isFinite(s.end) ||
      s.start < 0 ||
      s.end <= s.start ||
      s.end > 8 * 3600 ||
      Math.abs(s.start - previous) > 1e-5
    )
      return null;
    stages.push({ label: s.label.trim(), start: s.start, end: s.end });
    previous = s.end;
  }
  const duration = timeline.referenceImplementation?.durationSeconds;
  if (duration !== undefined && (!Number.isFinite(duration) || Math.abs(duration - previous) > 1e-5))
    return null;
  return stages;
}

export async function importTemplateBoard(project, id) {
  // Metadata discovery uses this module's pure validator. Import the resolver
  // only on a user selection to avoid running a catalog lookup during startup.
  const { storyboardTemplate } = await import('./templates.mjs');
  const { item, stages } = await storyboardTemplate(id);
  if ((project.board?.cards?.length ?? 0) + stages.length > 300)
    throw fail('加入此参考的阶段将超过 300 张分镜卡上限。');
  const notes = stages.map((s, index) => {
    const begin = Math.round(s.start * project.fps),
      end = Math.round(s.end * project.fps);
    if (end <= begin) throw fail('某一参考阶段在当前帧率下不足一帧，请提高帧率后再试。');
    return {
      type: 'add',
      title: s.label,
      frames: end - begin,
      note: [
        '参考《' + item.title + '》的第 ' + (index + 1) + ' 个阶段。',
        '原片 ' +
          s.start +
          '–' +
          s.end +
          ' 秒，采用上游推测时码。按 ' +
          project.fps +
          ' fps 对应第 ' +
          begin +
          ' 至 ' +
          end +
          ' 帧，结束帧不含。',
        'OpenMotion 目录 ID 为 ' + item.id + '。',
        ...(item.sourceUrl ? ['来源 ' + item.sourceUrl] : []),
      ].join('\n'),
    };
  });
  return { project: notes.reduce(editBoard, project), added: notes.length };
}
