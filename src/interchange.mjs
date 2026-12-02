import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { newProject, validateInterchangeTimeline } from './domain/index.mjs';
import { restoreWorkspaces } from './workspace/bundle.mjs';
import { validateTrackStates } from './domain/tracks.mjs';
import { restoreBoard } from './domain/board.mjs';
import { restoreNavigation } from './workspace/navigation.mjs';
import { canvasSettings } from './workspace/settings.mjs';
import { receiveAsset } from './media.mjs';
import { fail } from './store.mjs';
const run = promisify(execFile);
const archiveLimit = 512 * 1024 * 1024;

export async function restoreArchive(req, store) {
  const temp = await mkdtemp(path.join(store.root, 'restore-'));
  try {
    const zip = path.join(temp, 'source.zip');
    let bytes = 0;
    const limited = new Transform({
      transform(chunk, enc, next) {
        bytes += chunk.length;
        next(bytes > archiveLimit ? fail('工程包超过 512 MB。', 413) : null, chunk);
      },
    });
    await pipeline(req, limited, createWriteStream(zip, { mode: 0o600, flags: 'wx' }));
    const { stdout } = await run('unzip', ['-Z1', zip], { timeout: 10000, maxBuffer: 1024 * 1024 });
    const entries = stdout.trimEnd().split('\n');
    if (entries.length > 5000 || entries.filter((s) => s === 'motionweave.json').length !== 1)
      throw fail('请选择含 motionweave.json 的工作台导出包。');
    // Read only the manifest and its specifically named media entries. Never extract
    // archive paths, run scripts, or import the supplied editor HTML/skill files.
    const parsed = JSON.parse(
      (await run('unzip', ['-p', zip, 'motionweave.json'], { timeout: 8000, maxBuffer: 2 * 1024 * 1024 }))
        .stdout
    );
    if (
      parsed.schemaVersion !== 1 ||
      !Array.isArray(parsed.assets) ||
      parsed.assets.length > 128 ||
      !Array.isArray(parsed.clips)
    )
      throw fail('不支持的工程快照版本、尺寸或过多素材。');
    const id = randomUUID(),
      stage = path.join(temp, 'restored');
    const project = { ...newProject({ id, name: parsed.name }), ...canvasSettings(parsed) };
    await mkdir(path.join(stage, 'media'), { recursive: true, mode: 0o700 });
    const remap = new Map(),
      files = new Set();
    let inflated = 0;
    for (const previous of parsed.assets) {
      if (
        !previous ||
        typeof previous.id !== 'string' ||
        remap.has(previous.id) ||
        !/^assets\/media-\d+\.[a-z0-9]{2,5}$/.test(previous.file) ||
        entries.filter((e) => e === previous.file).length !== 1 ||
        files.has(previous.file)
      )
        throw fail('快照内的素材地址无效。');
      files.add(previous.file);
      const child = spawn('unzip', ['-p', zip, previous.file], { stdio: ['ignore', 'pipe', 'ignore'] });
      const done = once(child, 'close');
      done.catch(() => {});
      const timer = setTimeout(() => child.kill('SIGKILL'), 60000);
      const stream = child.stdout;
      stream.headers = {};
      stream.on('data', (chunk) => {
        inflated += chunk.length;
        if (inflated > archiveLimit) {
          stream.destroy(fail('解包素材超过上限。', 413));
          child.kill();
        }
      });
      try {
        const asset = await receiveAsset(stream, { dir: () => stage }, project, previous.name);
        if ((await done)[0] !== 0 || asset.kind !== previous.kind) throw fail('工程包素材不完整。');
        project.assets.push(asset);
        remap.set(previous.id, asset.id);
      } finally {
        clearTimeout(timer);
        child.kill();
      }
    }
    for (const a of parsed.assets) {
      if (!a.recipe) continue;
      const r = a.recipe;
      if (
        r.version !== 1 ||
        typeof r.operation !== 'string' ||
        !/^[a-zA-Z]{1,30}$/.test(r.operation) ||
        !Number.isSafeInteger(r.fps) ||
        !r.parameters ||
        typeof r.parameters !== 'object' ||
        Array.isArray(r.parameters) ||
        Buffer.byteLength(JSON.stringify(r.parameters)) > 300000 ||
        !Array.isArray(r.sources) ||
        r.sources.length < 1 ||
        r.sources.length > 4
      )
        throw fail('素材配方无效。');
      const sources = r.sources.map((ref) => {
        if (!remap.has(ref.assetId)) throw fail('素材配方缺少原媒体。');
        const fields = [
          'id',
          'track',
          'start',
          'duration',
          'sourceStart',
          'volume',
          'muted',
          'opacity',
          'scale',
          'x',
          'y',
        ];
        return {
          ...Object.fromEntries(fields.filter((k) => Object.hasOwn(ref, k)).map((k) => [k, ref[k]])),
          assetId: remap.get(ref.assetId),
        };
      });
      project.assets.find((v) => v.id === remap.get(a.id)).recipe = {
        version: 1,
        operation: r.operation,
        fps: r.fps,
        parameters: r.parameters,
        sources,
      };
    }
    project.clips = validateInterchangeTimeline(
      project,
      parsed.clips.map((c) => {
        if (c && Object.hasOwn(c, 'assetId')) {
          if (!remap.has(c.assetId)) throw fail('片段引用了未知素材。');
          return { ...c, assetId: remap.get(c.assetId) };
        }
        return c;
      })
    );
    Object.assign(project, restoreNavigation(project, parsed));
    if (parsed.board) project.board = restoreBoard(project, parsed.board, remap);
    if (parsed.trackStates) project.trackStates = validateTrackStates(parsed.trackStates);
    await restoreWorkspaces(zip, stage, parsed, project, remap, inflated);
    await store.save(stage, { project, undo: [], redo: [] });
    await rename(stage, store.dir(id));
    return project;
  } catch (e) {
    if (e.status) throw e;
    throw fail('工程包读取失败，请检查 ZIP 和素材。');
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
