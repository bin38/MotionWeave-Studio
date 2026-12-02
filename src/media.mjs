import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fail } from './store.mjs';
const run = promisify(execFile);
const formats = new Map(
  Object.entries({
    mp4: 'video',
    mov: 'video',
    m4v: 'video',
    webm: 'video',
    mp3: 'audio',
    m4a: 'audio',
    wav: 'audio',
    flac: 'audio',
    ogg: 'audio',
    jpg: 'image',
    jpeg: 'image',
    png: 'image',
    webp: 'image',
  })
);
export async function receiveAsset(req, store, project, name) {
  if (typeof name !== 'string' || !name.trim() || name.length > 180 || /[\/\\\x00-\x1f]/u.test(name))
    throw fail('请选择具有正常文件名的本地媒体。');
  const ext = path.extname(name).slice(1).toLowerCase(),
    kind = formats.get(ext);
  if (!kind) throw fail('暂不支持这个媒体格式。', 415);
  const limit = 512 * 1024 * 1024;
  if (Number(req.headers['content-length']) > limit) throw fail('单个素材上限为 512 MB。', 413);
  const id = randomUUID(),
    filename = id + '.' + ext,
    dest = path.join(store.dir(project.id), 'media', filename);
  let size = 0;
  const count = new Transform({
    transform(chunk, enc, next) {
      size += chunk.length;
      next(size > limit ? fail('素材过大。', 413) : null, chunk);
    },
  });
  try {
    await pipeline(req, count, createWriteStream(dest, { flags: 'wx', mode: 0o600 }));
    const { stdout } = await run(
      'ffprobe',
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file,pipe',
        '-format_whitelist',
        'mov,matroska,webm,mp3,wav,flac,ogg,image2,png_pipe,jpeg_pipe,webp_pipe',
        '-show_entries',
        'format=duration:stream=index,codec_type,width,height',
        '-of',
        'json',
        dest,
      ],
      { timeout: 20000, maxBuffer: 128 * 1024 }
    );
    const info = JSON.parse(stdout),
      stream = info.streams?.find((s) => s.codec_type === (kind === 'audio' ? 'audio' : 'video'));
    if (!stream) throw fail('无法读取此素材的音视频流。', 415);
    const seconds = Number(info.format?.duration);
    const durationFrames = kind === 'image' ? undefined : Math.max(1, Math.round(seconds * project.fps));
    if (kind !== 'image' && (!Number.isFinite(durationFrames) || !(seconds > 0)))
      throw fail('无法读取素材时长。', 415);
    return {
      id,
      name,
      kind,
      url: '/api/projects/' + project.id + '/media/' + filename,
      durationFrames,
      ...(kind === 'image' ? {} : { durationSeconds: seconds }),
      width: stream.width,
      height: stream.height,
    };
  } catch (e) {
    await rm(dest, { force: true });
    if (e.status) throw e;
    if (e.code === 'ENOENT') throw fail('请先安装 FFmpeg 及 ffprobe。', 503);
    throw fail('导入失败，请检查文件格式和媒体内容。', 415);
  }
}
