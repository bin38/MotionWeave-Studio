import { lstat, readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { renderPreparedSource } from './index.mjs';

async function smallText(file) {
  const info = await lstat(file);
  if (!info.isFile() || info.size > 16 * 1024 * 1024) throw Error('工程入口需要是 16 MiB 以内的普通文件。');
  return readFile(file, 'utf8');
}
function validRate(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1 || n > 120) throw Error('原生工程的导出帧率必须在 1 至 120 fps。');
  return n;
}
async function savedRate(sourceDirectory) {
  try {
    return JSON.parse(await smallText(join(sourceDirectory, 'motionweave.json'))).fps;
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}
export async function renderNativeWorkspace({ engine, sourceDirectory, directory, signal, fps }) {
  if (!isAbsolute(sourceDirectory) || !isAbsolute(directory) || sourceDirectory === directory)
    throw Error('渲染需要独立的绝对快照与交付目录。');
  signal?.throwIfAborted();
  if (engine === 'editroom') {
    try {
      await smallText(join(sourceDirectory, 'Timeline.room'));
      return await renderPreparedSource({
        format: 'mp4-native',
        directory,
        content: sourceDirectory,
        signal,
      });
    } catch (e) {
      if (signal?.aborted) throw e;
      throw Error(
        '此 .room 未能通过工作台原生渲染器处理。可使用 Editroom 原生导出 MP4 后回传。' + e.message,
        { cause: e }
      );
    }
  }
  if (!['openfilm', 'openmotion'].includes(engine)) throw Error('未知的原生工程引擎。');
  const hyper = engine === 'openmotion';
  const html = await smallText(join(sourceDirectory, hyper ? 'index.html' : 'film.html'));
  let declared;
  if (hyper) {
    const tag = /<[a-z][^>]*\bdata-composition-id\s*=\s*["'][^"']+["'][^>]*>/i.exec(html)?.[0];
    if (!tag) throw Error('入口缺少 HyperFrames composition 标识。');
    declared = /\bdata-fps\s*=\s*["']([.\d]+)["']/i.exec(tag)?.[1];
  }
  // OpenFilm takes fps as a delivery choice. Preserve the workspace project's
  // rate when the editor has not stored a different choice.
  const rate = validRate(declared ?? fps ?? (await savedRate(sourceDirectory)) ?? 30);
  return renderPreparedSource({
    format: hyper ? 'mp4-hyperframes' : 'mp4',
    directory,
    content: sourceDirectory,
    fps: rate,
    signal,
  });
}
