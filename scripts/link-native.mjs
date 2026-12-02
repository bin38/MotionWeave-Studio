import { openAsBlob } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const mediaTypes = new Set(['.mp4', '.mov', '.webm', '.m4v', '.wav', '.mp3', '.flac', '.ogg', '.m4a']);
const help = `将原编辑器已导出的音视频链接到一个本机 MotionWeave 工程。

node scripts/link-native.mjs --project <工程ID> --source <原工程目录或.room> --media <成片路径> [--start <起始帧>] [--port 4317]
node scripts/link-native.mjs --project <工程ID> --source <原工程目录或.room> --media <更新的成片路径> --asset <原素材ID> [--port 4317]

首次链接把文件加入素材库。--start 同时把素材放入时间轴。--asset 替换此素材的媒体，已有片段继续引用原 ID。
支持含 data-composition-id 的 HyperFrames/OpenMotion index.html、OpenFilm 的 film.html 和 Editroom 的 .room。
只向本机发送选定的媒体、基本文件名和原工程格式。用 GET /api/projects 可查看工程 ID。`;

async function isFile(filename) {
  try { return (await lstat(filename)).isFile(); }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false; throw error; }
}

async function hyperframesEntry(file) {
  if (!await isFile(file)) return false;
  const handle = await open(file, 'r');
  try {
    // The attribute belongs to the composition's root tag. Do not execute the page.
    const buffer = Buffer.alloc(256 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return /<[a-z][^<>]*\sdata-composition-id\s*=\s*["'][^"']+["']/i.test(buffer.toString('utf8', 0, bytesRead));
  } finally { await handle.close(); }
}

export async function identifySource(source) {
  const selected = resolve(source);
  const info = await lstat(selected);
  if (info.isFile() && extname(selected).toLowerCase() === '.room') {
    return { sourceFormat:'editroom', sourceEntry:basename(selected) };
  }
  const candidates = [];
  if (info.isDirectory() || (info.isFile() && basename(selected) === 'film.html')) {
    if (await isFile(info.isDirectory() ? join(selected, 'film.html') : selected)) {
      candidates.push({ sourceFormat:'openfilm', sourceEntry:'film.html' });
    }
  }
  if (info.isDirectory() || (info.isFile() && basename(selected) === 'index.html')) {
    if (await hyperframesEntry(info.isDirectory() ? join(selected, 'index.html') : selected)) {
      candidates.push({ sourceFormat:'openmotion', sourceEntry:'index.html' });
    }
  }
  if (candidates.length === 2) throw Error('目录内有两种工程，请用 --source 指向具体的 film.html 或 index.html。');
  if (candidates.length === 0) throw Error('找不到受支持的工程入口。请提供原工程目录、入口 HTML 或 .room 文件。');
  return candidates[0];
}

function numberArg(raw, label, min, max) {
  const n = Number(raw);
  if (!/^\d+$/.test(String(raw)) || !Number.isSafeInteger(n) || n < min || n > max) throw Error(`${label} 需要 ${min} 至 ${max} 的整数。`);
  return n;
}

const shellArg = value => "'" + String(value).replaceAll("'", "'\\''") + "'";

export async function linkNative(args, request = fetch) {
  const { values } = parseArgs({ args, strict:true, options:{
    project:{type:'string'}, source:{type:'string'}, media:{type:'string'},
    start:{type:'string'}, asset:{type:'string'}, port:{type:'string', default:'4317'}, help:{type:'boolean'}
  } });
  if (values.help) return { help };
  if (!uuid.test(values.project ?? '') || !values.source || !values.media) throw Error('请提供有效的 --project、--source 和 --media。');
  if (values.asset !== undefined && !uuid.test(values.asset)) throw Error('--asset 需要有效的素材 ID。');
  if (values.asset && values.start !== undefined) throw Error('原位更新会保留已有时间轴位置，请省略 --start。');
  const start = values.start === undefined ? null : numberArg(values.start, '--start', 0, 24 * 3600 * 8 - 1);
  const port = numberArg(values.port, '--port', 1, 65535);
  const source = await identifySource(values.source);
  const media = resolve(values.media);
  const name = basename(media);
  if (!mediaTypes.has(extname(media).toLowerCase())) throw Error('请选择已导出的音频或视频文件。');
  if (/[\\/\x00-\x1f\x7f]/u.test(name) || name.length > 180 ||
      /[\\/\x00-\x1f\x7f]/u.test(source.sourceEntry) || source.sourceEntry.length > 150) {
    throw Error('文件基本名无效。');
  }
  const info = await lstat(media);
  if (!info.isFile() || info.size === 0 || info.size > 512 * 1024 * 1024) throw Error('请选择普通的非空音视频文件（最大 512 MiB）。');
  const base = 'http://127.0.0.1:' + port + '/api/projects/' + values.project;
  async function api(suffix, body, type) {
    const response = await request(base + suffix, {
      method:body === undefined ? 'GET' : 'POST', redirect:'error', signal:AbortSignal.timeout(300000),
      headers:{'X-MotionWeave':'studio', ...(type ? { 'Content-Type':type } : {})}, body
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || 'Studio 返回 HTTP ' + response.status);
    if (result.id !== values.project || !Array.isArray(result.assets) || !Number.isSafeInteger(result.revision)) {
      throw Error('Studio 的工程响应无效。');
    }
    return result;
  }
  const original = await api('');
  if (values.asset && !original.assets.some(a => a.id === values.asset)) throw Error('当前工程中没有这个素材。');
  const q = new URLSearchParams({ name, revision:String(original.revision), ...source });
  const endpoint = values.asset ? '/media/' + values.asset + '/replace' : '/assets';
  const data = await openAsBlob(media);
  let saved = await api(endpoint + '?' + q, data, 'application/octet-stream');
  const asset = values.asset ? saved.assets.find(a => a.id === values.asset) :
    saved.assets.find(a => !original.assets.some(old => old.id === a.id));
  if (!uuid.test(asset?.id ?? '')) throw Error('Studio 已接收文件，但没有返回有效的素材 ID；请检查素材库。');
  if (start !== null) {
    try {
      saved = await api('/edit', JSON.stringify({revision:saved.revision, op:{type:'addAsset', assetId:asset.id, start}}), 'application/json');
    } catch (error) {
      throw Error(`已导入素材 ${asset.id}，放入时间轴失败：${error.message}。可以在素材库选中它再添加，无需重新上传。`);
    }
  }
  const refresh = ['node scripts/link-native.mjs', '--project', values.project, '--source', shellArg(values.source),
    '--media', shellArg(values.media), '--asset', asset.id, '--port', String(port)].join(' ');
  return { projectId:saved.id, assetId:asset.id, revision:saved.revision, sourceFormat:source.sourceFormat, refresh };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = await linkNative(process.argv.slice(2));
    console.log(result.help ?? JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message === 'fetch failed' ? '无法连接本机 Studio。请先启动服务并核对端口。' : error.message);
    process.exitCode = 1;
  }
}
