import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createWriteStream, constants } from 'node:fs';
import { copyFile, link, mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { fail, validId } from '../store.mjs';

const run = promisify(execFile);
const mib = 1024 * 1024;
export const attachmentLimit = 8;
const maxProjectAttachments = 128;
const storedTextLimit = 24000;
const inputTypes = [
  ['txt md markdown srt vtt csv tsv json', 'text', 'text/plain', 2],
  ['pdf', 'document', 'application/pdf', 32],
  ['docx', 'document', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 32],
  ['pptx', 'document', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 32],
  ['xlsx', 'document', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 32],
  ['jpg jpeg', 'image', 'image/jpeg', 24],
  ['png', 'image', 'image/png', 24],
  ['webp', 'image', 'image/webp', 24],
  ['mp4 m4v', 'video', 'video/mp4', 256],
  ['mov', 'video', 'video/quicktime', 256],
  ['webm', 'video', 'video/webm', 256],
  ['wav', 'audio', 'audio/wav', 128],
  ['mp3', 'audio', 'audio/mpeg', 128],
  ['m4a', 'audio', 'audio/mp4', 128],
  ['flac', 'audio', 'audio/flac', 128],
  ['ogg', 'audio', 'audio/ogg', 128],
];
export const attachmentTypes = Object.freeze(
  Object.fromEntries(
    inputTypes.flatMap(([extensions, kind, mime, mb]) =>
      extensions.split(' ').map((ext) => ['.' + ext, Object.freeze({ kind, mime, bytes: mb * mib })])
    )
  )
);
const demuxers = {
  png: 'png_pipe',
  jpg: 'jpeg_pipe',
  jpeg: 'jpeg_pipe',
  webp: 'webp_pipe',
  webm: 'matroska',
  mp4: 'mov',
  m4v: 'mov',
  mov: 'mov',
  m4a: 'mov',
  wav: 'wav',
  mp3: 'mp3',
  flac: 'flac',
  ogg: 'ogg',
};
const mediaKinds = new Set(['image', 'video', 'audio']);
const reader = (name) => fileURLToPath(new URL(name, import.meta.url));
const pathWithin = (store, project, id) => {
  if (!validId(id)) throw fail('附件 ID 无效。');
  return path.join(store.dir(project.id), 'references', id);
};
const safeName = (name) => {
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    Buffer.byteLength(name) > 240 ||
    /[\/\\\x00-\x1f\x7f]/u.test(name)
  )
    throw fail('请选择具有正常文件名的附件。');
  const extension = path.extname(name).toLowerCase();
  if (['.heic', '.heif'].includes(extension))
    throw fail('请将 HEIC/HEIF 照片转存为 JPEG 或 PNG 后上传。', 415);
  const type = attachmentTypes[extension];
  if (!type) throw fail('不支持此附件格式，可上传图像、音视频、文本、PDF 或 Office 文档。', 415);
  return type;
};
function fileEntry(project, id) {
  if (!validId(id)) throw fail('附件 ID 无效。');
  const item = (project.attachments || []).find((a) => a.id === id);
  if (!item) throw fail('当前工程没有这个附件。', 404);
  return item;
}
function assertBatch(ids) {
  if (
    !Array.isArray(ids) ||
    ids.length > attachmentLimit ||
    ids.some((id) => !validId(id)) ||
    new Set(ids).size !== ids.length
  )
    throw fail('单条消息最多引用 8 个不同的工程文件。');
}
// Public imports and re-sampling existing assets share a bounded worker queue.
// Each parser uses at most one subprocess at a time.
let activeParsers = 0;
const waitingParsers = new Set();
async function withParser(signal, work) {
  signal?.throwIfAborted();
  if (activeParsers < 3) {
    activeParsers++;
  } else {
    if (waitingParsers.size >= 16) throw fail('附件解析队列已满，请稍后再提交。', 429);
    await new Promise((resolve, reject) => {
      function resume() {
        signal?.removeEventListener('abort', abort);
        resolve();
      }
      function abort() {
        waitingParsers.delete(resume);
        reject(signal.reason);
      }
      waitingParsers.add(resume);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
  try {
    signal?.throwIfAborted();
    return await work();
  } finally {
    const next = waitingParsers.values().next().value;
    if (next) {
      waitingParsers.delete(next);
      next();
    } else activeParsers--;
  }
}

const processEnv = () => ({
  PATH: process.env.PATH,
  LANG: 'C',
  LC_ALL: 'C',
  SystemRoot: process.env.SystemRoot,
});
async function limitedCommand(cmd, args, signal, options = {}) {
  signal?.throwIfAborted();
  try {
    return await run(cmd, args, {
      timeout: 20000,
      killSignal: 'SIGKILL',
      maxBuffer: 2 * mib,
      signal,
      env: processEnv(),
      ...options,
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (error.code === 'ENOENT') throw fail('本机缺少 ' + path.basename(cmd) + '，请安装对应解析工具。', 503);
    throw fail('附件内容损坏、受密码保护或超过本机解析限制。', 415);
  }
}
async function magicBytes(file, ext) {
  const f = await open(file, 'r');
  const magic = Buffer.alloc(64);
  try {
    await f.read(magic);
  } finally {
    await f.close();
  }
  const ascii = (position, value) => magic.toString('latin1', position, position + value.length) === value;
  let ok = true;
  switch (ext) {
    case 'pdf':
      ok = ascii(0, '%PDF-');
      break;
    case 'docx':
    case 'pptx':
    case 'xlsx':
      ok = ascii(0, 'PK\x03\x04');
      break;
    case 'jpg':
    case 'jpeg':
      ok = magic.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
      break;
    case 'png':
      ok = magic.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      break;
    case 'webp':
      ok = ascii(0, 'RIFF') && ascii(8, 'WEBP');
      break;
    case 'wav':
      ok = (ascii(0, 'RIFF') || ascii(0, 'RF64')) && ascii(8, 'WAVE');
      break;
    case 'flac':
      ok = ascii(0, 'fLaC');
      break;
    case 'ogg':
      ok = ascii(0, 'OggS');
      break;
    case 'mp3':
      ok = ascii(0, 'ID3') || (magic[0] === 255 && (magic[1] & 224) === 224);
      break;
    case 'webm':
      ok = magic.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163]));
      break;
    case 'mp4':
    case 'mov':
    case 'm4v':
    case 'm4a':
      ok = ['ftyp', 'wide', 'mdat', 'moov', 'free', 'skip'].some((s) => ascii(4, s));
      break;
  }
  if (!ok) throw fail('文件内容与扩展名不吻合。', 415);
}
function textFromBytes(bytes) {
  let encoding = 'utf-8';
  if (bytes[0] === 255 && bytes[1] === 254) encoding = 'utf-16le';
  if (bytes[0] === 254 && bytes[1] === 255) encoding = 'utf-16be';
  let text;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw fail('文本文件需要 UTF-8，或带字节序标记的 UTF-16 编码。', 415);
  }
  if (/[\x00-\x08\x0b\x0e-\x1f]/.test(text)) throw fail('无法将二进制内容作为文本读取。', 415);
  return text;
}
async function pdf(file, folder, signal) {
  let out;
  if (process.platform === 'darwin') {
    const { stdout } = await limitedCommand(
      '/usr/bin/sandbox-exec',
      [
        '-p',
        '(version 1)(allow default)(deny network-outbound (remote ip "*:*"))',
        '/usr/bin/osascript',
        '-l',
        'JavaScript',
        reader('pdfkit.js'),
        file,
        path.join(folder, 'frame-0.jpg'),
      ],
      signal
    );
    out = JSON.parse(stdout);
  } else {
    const { stdout: info } = await limitedCommand('pdfinfo', [file], signal);
    const pages = Number(info.match(/^Pages:\s*(\d+)/m)?.[1]);
    if (!(pages > 0)) throw fail('无法读取 PDF 页数。', 415);
    const { stdout: text } = await limitedCommand(
      'pdftotext',
      ['-f', '1', '-l', String(Math.min(20, pages)), '-enc', 'UTF-8', file, '-'],
      signal
    );
    await limitedCommand(
      'pdftoppm',
      ['-f', '1', '-singlefile', '-scale-to', '640', '-jpeg', file, path.join(folder, 'frame-0')],
      signal
    );
    out = {
      pages,
      text: text.slice(0, storedTextLimit),
      truncated: pages > 20 || text.length > storedTextLimit,
    };
  }
  return {
    text: out.text,
    pages: out.pages,
    truncated: out.truncated,
    frames: [{ label: '首页' }],
    summary: 'PDF · ' + out.pages + ' 页' + (!out.text.trim() ? ' · 无可选文字，附首页预览' : ''),
  };
}
async function document(file, ext, folder, signal) {
  if (ext === 'pdf') return pdf(file, folder, signal);
  const { stdout } = await limitedCommand('python3', ['-I', reader('office-extract.py'), file, ext], signal);
  const parsed = JSON.parse(stdout);
  return {
    ...parsed,
    frames: [],
    summary: parsed.summary + (!parsed.text.trim() ? ' · 未提取到可读文字' : ''),
  };
}
function ffInput(ext) {
  const format = demuxers[ext];
  if (!format) throw fail('暂不能为该素材生成参考图。', 415);
  return [
    '-max_alloc',
    String(256 * mib),
    '-protocol_whitelist',
    'fd',
    '-f',
    format,
    ...(format === 'mov' ? ['-enable_drefs', '0', '-use_absolute_path', '0'] : []),
    '-i',
    'fd:',
  ];
}

// A real file descriptor on stdin remains seekable, including for MP4 with a
// trailing moov atom. Input demuxers receive neither a filesystem URL nor a
// protocol permitting additional paths, playlists or network resources.
async function readMedia(cmd, args, file, signal, timeout = 20000, captureDiagnostics = false) {
  signal?.throwIfAborted();
  const source = await open(file, 'r');
  let child;
  try {
    child = spawn(cmd, args, {
      stdio: [source.fd, 'pipe', captureDiagnostics ? 'pipe' : 'ignore'],
      env: processEnv(),
      timeout,
      killSignal: 'SIGKILL',
      signal,
      windowsHide: true,
    });
    const done = once(child, 'close');
    done.catch(() => {});
    const diagnostic = [];
    let diagnosticSize = 0,
      tooLarge = false;
    child.stderr?.on('data', (chunk) => {
      diagnosticSize += chunk.length;
      if (diagnosticSize > 2 * mib) {
        tooLarge = true;
        child.kill('SIGKILL');
      } else diagnostic.push(chunk);
    });
    const output = [];
    let size = 0;
    for await (const chunk of child.stdout) {
      size += chunk.length;
      if (size > 2 * mib) throw fail('媒体元数据过大。', 415);
      output.push(chunk);
    }
    const [code] = await done;
    if (tooLarge) throw fail('分析日志过多，请缩短素材区间。', 413);
    if (code !== 0) throw fail('无法解码此媒体，请检查格式、文件内容及 FFmpeg 的 fd 协议支持。', 415);
    return {
      stdout: Buffer.concat(output).toString('utf8'),
      stderr: Buffer.concat(diagnostic).toString('utf8'),
    };
  } catch (error) {
    signal?.throwIfAborted();
    if (error.code === 'ENOENT') throw fail('本机缺少 ' + cmd + '，请安装 FFmpeg。', 503);
    throw error;
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await source.close();
  }
}

// beforeInput / afterInput are argument arrays supplied by the studio's fixed
// media operations, never raw command-line switches from a chat request.
export async function runReferenceFfmpeg({
  file,
  beforeInput = [],
  afterInput,
  signal,
  timeout = 30000,
  captureDiagnostics = false,
}) {
  const ext = path.extname(file).slice(1).toLowerCase();
  return withParser(signal, () =>
    readMedia(
      'ffmpeg',
      [
        '-v',
        'error',
        '-nostdin',
        '-threads',
        '1',
        '-filter_threads',
        '1',
        '-filter_complex_threads',
        '1',
        ...beforeInput,
        ...ffInput(ext),
        ...afterInput,
      ],
      file,
      signal,
      Math.min(120000, timeout),
      captureDiagnostics
    )
  );
}

async function inspectMedia(file, ext, kind, folder, signal) {
  const input = ffInput(ext);
  const { stdout } = await readMedia(
    'ffprobe',
    [
      '-v',
      'error',
      ...input,
      '-show_entries',
      'format=duration:stream=index,codec_type,width,height:stream_disposition=attached_pic',
      '-of',
      'json',
    ],
    file,
    signal
  );
  const { streams = [], format = {} } = JSON.parse(stdout);
  const stream = streams.find((s) =>
    kind === 'audio' ? s.codec_type === 'audio' : s.codec_type === 'video' && !s.disposition?.attached_pic
  );
  if (!stream) throw fail('文件没有与所选格式相符的音视频流。', 415);
  const duration = kind === 'image' ? undefined : Number(format.duration);
  if (kind !== 'image' && (!(duration > 0) || duration > 86400))
    throw fail('附件时长无效或超过 24 小时。', 415);
  if (
    kind !== 'audio' &&
    (!(stream.width > 0) || !(stream.height > 0) || stream.width * stream.height > 40_000_000)
  )
    throw fail('图像超过 4000 万像素或缺少有效尺寸。', 415);
  const meta = { width: stream.width, height: stream.height, duration, frames: [] };
  const ff = [
    '-v',
    'error',
    '-nostdin',
    '-threads',
    '1',
    '-filter_threads',
    '1',
    '-filter_complex_threads',
    '1',
  ];
  if (kind === 'audio') {
    const seconds = Math.min(duration, 60);
    await readMedia(
      'ffmpeg',
      [
        ...ff,
        ...input,
        '-filter_complex',
        `[0:a:0]atrim=duration=${seconds},aresample=8000,aformat=channel_layouts=mono,showwavespic=s=640x128:colors=0x66cc99[wave]`,
        '-map',
        '[wave]',
        '-frames:v',
        '1',
        '-threads',
        '1',
        '-q:v',
        '4',
        path.join(folder, 'frame-0.jpg'),
      ],
      file,
      signal
    );
    meta.frames.push({ label: '音频波形（前 ' + seconds.toFixed(1) + ' 秒）' });
    meta.summary = '音频 · ' + duration.toFixed(2) + ' 秒 · 波形预览 · 语音内容尚未转写';
  } else {
    const times =
      kind === 'image'
        ? [0]
        : [
            ...new Set(
              duration < 0.15
                ? [0]
                : [0.1, 0.5, 0.9].map((r) =>
                    Math.min(Math.max(0, duration - 0.06), Math.floor(duration * r * 1000) / 1000)
                  )
            ),
          ];
    for (const [i, time] of times.entries()) {
      const target = path.join(folder, 'frame-' + i + '.jpg');
      await readMedia(
        'ffmpeg',
        [
          ...ff,
          '-ss',
          String(time),
          ...input,
          '-map',
          '0:' + stream.index,
          '-an',
          '-sn',
          '-vf',
          "scale=w='min(768,iw)':h='min(768,ih)':force_original_aspect_ratio=decrease,setsar=1",
          '-frames:v',
          '1',
          '-threads',
          '1',
          '-q:v',
          '4',
          target,
        ],
        file,
        signal
      );
      if (
        !(await stat(target).then(
          (s) => s.isFile() && s.size > 0,
          () => false
        ))
      )
        continue;
      meta.frames.push({
        index: i,
        label: kind === 'image' ? '参考图' : time.toFixed(2) + ' 秒',
        ...(kind === 'video' ? { time } : {}),
      });
    }
    if (!meta.frames.length) throw fail('本机解码器无法提取附件画面。', 415);
    meta.summary =
      (kind === 'image' ? '图像' : '视频 · ' + duration.toFixed(2) + ' 秒') +
      ' · ' +
      stream.width +
      '×' +
      stream.height +
      (kind === 'video' ? ' · ' + meta.frames.length + ' 个采样画面' : '');
  }
  return meta;
}
async function inspect(file, ext, kind, folder, signal) {
  await magicBytes(file, ext);
  if (mediaKinds.has(kind)) return inspectMedia(file, ext, kind, folder, signal);
  if (kind === 'document') return document(file, ext, folder, signal);
  const text = textFromBytes(await readFile(file));
  if (ext === 'json')
    try {
      JSON.parse(text);
    } catch {
      throw fail('JSON 附件语法无效。', 415);
    }
  return {
    text: text.slice(0, storedTextLimit),
    truncated: text.length > storedTextLimit,
    frames: [],
    summary: ext.toUpperCase() + ' 文本 · ' + text.length + ' 字符',
  };
}
async function saveUpload(req, file, limit, signal) {
  if (Number(req.headers?.['content-length']) > limit)
    throw fail('此类附件上限为 ' + limit / mib + ' MiB。', 413);
  let size = 0;
  const counter = new Transform({
    transform(chunk, enc, next) {
      size += chunk.length;
      next(size > limit ? fail('附件超过大小上限。', 413) : null, chunk);
    },
  });
  await pipeline(req, counter, createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal });
  if (!size) throw fail('附件为空。', 415);
  return size;
}
export function uploadAttachment(options) {
  return withParser(options.signal, () => receiveAttachment(options));
}
async function receiveAttachment({ req, store, project, name, signal }) {
  if ((project.attachments || []).length >= maxProjectAttachments)
    throw fail('本工程最多保留 128 份参考附件。', 413);
  const type = safeName(name),
    ext = path.extname(name).slice(1).toLowerCase(),
    id = randomUUID();
  const folder = pathWithin(store, project, id);
  await mkdir(path.dirname(folder), { recursive: true, mode: 0o700 });
  await mkdir(folder, { mode: 0o700 });
  try {
    const file = path.join(folder, 'source.' + ext);
    const size = await saveUpload(req, file, type.bytes, signal);
    const analysis = await inspect(file, ext, type.kind, folder, signal);
    await writeFile(path.join(folder, 'analysis.json'), JSON.stringify(analysis), {
      mode: 0o600,
      flag: 'wx',
    });
    const base = '/api/projects/' + project.id + '/attachments/' + id;
    const previewUrl = analysis.frames.length ? base + '/preview' : undefined;
    return {
      id,
      name,
      kind: type.kind,
      mime: type.mime,
      size,
      summary: analysis.summary,
      width: analysis.width,
      height: analysis.height,
      duration: analysis.duration,
      pages: analysis.pages,
      truncated: !!analysis.truncated,
      textChars: analysis.text?.length,
      url: base + '/file',
      previewUrl,
      thumbnailUrl: previewUrl,
    };
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
}
export async function destroyAttachment({ store, project, id }) {
  await rm(pathWithin(store, project, id), { recursive: true, force: true });
}
export async function openAttachment({ store, project, id, preview = false }) {
  const item = fileEntry(project, id),
    folder = pathWithin(store, project, id);
  if (preview) {
    const meta = JSON.parse(await readFile(path.join(folder, 'analysis.json'), 'utf8'));
    if (!meta.frames.length) throw fail('该附件无缩略图。', 404);
    return {
      file: path.join(folder, 'frame-' + (meta.frames[0].index || 0) + '.jpg'),
      name: 'preview.jpg',
      mime: 'image/jpeg',
    };
  }
  const ext = path.extname(item.name).toLowerCase();
  return { file: path.join(folder, 'source' + ext), name: item.name, mime: item.mime };
}
async function readReference(item, analysis, folder, signal) {
  const images = [];
  for (const [i, frame] of analysis.frames.entries()) {
    const name = item.name + ' · ' + frame.label;
    const data = await readFile(path.join(folder, 'frame-' + (frame.index ?? i) + '.jpg'), { signal });
    if (data.length > 2 * mib) throw fail('参考图超过模型输入上限。', 413);
    images.push({
      id: item.id,
      sourceId: item.id,
      name,
      mime: 'image/jpeg',
      data,
      ...(frame.time !== undefined ? { time: frame.time } : {}),
    });
  }
  return {
    item: {
      id: item.id,
      sourceId: item.id,
      name: item.name,
      kind: item.kind,
      mime: item.mime,
      size: item.size,
      summary: analysis.summary,
      ...(item.assetId ? { assetId: item.assetId } : {}),
      ...(analysis.pages ? { pages: analysis.pages } : {}),
      ...(analysis.text !== undefined ? { text: analysis.text } : {}),
      truncated: !!analysis.truncated,
      ...(Number.isFinite(analysis.duration) ? { duration: analysis.duration } : {}),
      ...(images.length
        ? { samples: images.map(({ name, time }) => (time !== undefined ? { name, time } : { name })) }
        : {}),
    },
    images,
  };
}
function bundle(rows) {
  let remaining = 48000;
  for (let i = 0; i < rows.length; i++) {
    const item = rows[i].item;
    if (item.text === undefined) continue;
    const laterText = rows.slice(i).filter((r) => r.item.text !== undefined).length;
    const cap = Math.min(16000, Math.floor(remaining / laterText));
    if (item.text.length > cap) {
      item.text = item.text.slice(0, cap);
      item.truncated = true;
    }
    remaining -= item.text.length;
  }
  return { items: rows.map((row) => row.item), images: rows.flatMap((row) => row.images) };
}
export async function prepareReferences({ store, project, ids = [], signal }) {
  assertBatch(ids);
  const rows = [];
  for (const id of ids) {
    signal?.throwIfAborted();
    const item = fileEntry(project, id),
      folder = pathWithin(store, project, id);
    const meta = JSON.parse(await readFile(path.join(folder, 'analysis.json'), { encoding: 'utf8', signal }));
    rows.push(await readReference(item, meta, folder, signal));
  }
  return bundle(rows);
}
export async function prepareAssetReferences({ store, project, ids = [], signal }) {
  assertBatch(ids);
  const rows = [];
  for (const id of ids) {
    signal?.throwIfAborted();
    const asset = project.assets.find((a) => a.id === id);
    if (!asset) throw fail('当前工程没有这个素材。', 404);
    const type = safeName(asset.name),
      ext = path.extname(asset.name).slice(1).toLowerCase();
    const root = path.join(store.dir(project.id), 'references');
    await mkdir(root, { recursive: true, mode: 0o700 });
    const folder = await mkdtemp(path.join(root, '.asset-'));
    try {
      const file = store.assetPath(project, asset),
        info = await stat(file);
      if (!mediaKinds.has(asset.kind) || type.kind !== asset.kind)
        throw fail('素材类型不支持作为参考。', 415);
      const meta = await withParser(signal, () => inspectMedia(file, ext, asset.kind, folder, signal));
      rows.push(
        await readReference(
          { id, assetId: id, name: asset.name, kind: asset.kind, mime: type.mime, size: info.size },
          meta,
          folder,
          signal
        )
      );
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }
  return bundle(rows);
}
export async function materializeAttachment({ store, project, id }) {
  const item = fileEntry(project, id);
  if (!mediaKinds.has(item.kind)) throw fail('只有图像、视频和音频可加入素材库。');
  const old = project.assets.find((asset) => asset.id === (item.assetId || id));
  if (old) return { asset: old, created: false };
  const { file } = await openAttachment({ store, project, id });
  const name = id + path.extname(item.name).toLowerCase(),
    destination = path.join(store.dir(project.id), 'media', name);
  // Run in the store's serialized mutation. A prior failed metadata save may
  // have left the identical immutable bytes at the destination.
  try {
    await link(file, destination);
  } catch (error) {
    if (error.code === 'EEXIST') {
      const [a, b] = await Promise.all([stat(file), stat(destination)]);
      if (a.ino !== b.ino || a.dev !== b.dev) throw fail('素材文件已存在且与附件不匹配。', 409);
    } else if (error.code === 'EXDEV' || error.code === 'EPERM' || error.code === 'ENOTSUP') {
      await copyFile(file, destination, constants.COPYFILE_EXCL);
    } else throw error;
  }
  return {
    created: true,
    asset: {
      id,
      name: item.name,
      kind: item.kind,
      url: '/api/projects/' + project.id + '/media/' + name,
      ...(Number.isFinite(item.duration)
        ? { durationFrames: Math.max(1, Math.round(item.duration * project.fps)) }
        : {}),
      width: item.width,
      height: item.height,
    },
  };
}
