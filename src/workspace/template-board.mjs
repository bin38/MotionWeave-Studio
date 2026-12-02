import { editBoard } from '../domain/board.mjs';
import { fail } from '../store.mjs';
import { storyboardTemplate } from './templates.mjs';

export async function importTemplateBoard(project, id) {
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
