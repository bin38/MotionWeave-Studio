import { mkdir, readFile, readdir, rename, writeFile, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { assertUnlocked } from './domain/tracks.mjs';
import { boundedNavigation } from './workspace/navigation.mjs';
import { newProject } from './domain/index.mjs';

export const validId = (value) =>
  typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
export function fail(message, status = 400) {
  return Object.assign(new Error(message), { status });
}
const demoFile = new URL('../assets/weave.mp4', import.meta.url);

export class Store {
  constructor(root) {
    this.root = path.resolve(root);
    this.pending = new Map();
  }
  dir(id) {
    if (!validId(id)) throw fail('没有找到这个工程。', 404);
    return path.join(this.root, 'projects', id);
  }
  async init() {
    await mkdir(path.join(this.root, 'projects'), { recursive: true, mode: 0o700 });
    if (!(await this.list()).length) await this.create('编织光谱', true);
  }
  async list() {
    const result = [];
    for (const ent of await readdir(path.join(this.root, 'projects'), { withFileTypes: true })) {
      if (!ent.isDirectory() || !validId(ent.name)) continue;
      const { project } = await this.read(ent.name);
      result.push({ id: project.id, name: project.name });
    }
    return result.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  }
  async read(id) {
    try {
      return JSON.parse(await readFile(path.join(this.dir(id), 'project.json'), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') throw fail('没有找到这个工程。', 404);
      throw error;
    }
  }
  async save(dir, snapshot) {
    const tmp = path.join(dir, '.save-' + randomUUID());
    await writeFile(tmp, JSON.stringify(snapshot), { mode: 0o600, flag: 'wx' });
    await rename(tmp, path.join(dir, 'project.json'));
  }
  async create(name, demo = false) {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 100)
      throw fail('工程名称须为 1 至 100 个字符。');
    const id = randomUUID(),
      dir = this.dir(id),
      staging = path.join(this.root, 'projects', '.new-' + id);
    const project = newProject({ id, name: name.trim(), demo });
    project.revision = 0;
    project.canUndo = false;
    project.canRedo = false;
    await mkdir(path.join(staging, 'media'), { recursive: true, mode: 0o700 });
    if (demo) {
      const assetId = randomUUID();
      await copyFile(demoFile, path.join(staging, 'media', assetId + '.mp4'));
      project.assets.push({
        id: assetId,
        name: '光带习作.mp4',
        kind: 'video',
        durationFrames: 144,
        url: '/api/projects/' + id + '/media/' + assetId + '.mp4',
      });
      project.clips.unshift({
        id: randomUUID(),
        assetId,
        kind: 'video',
        track: 'V1',
        start: 0,
        sourceStart: 0,
        duration: 144,
      });
    }
    await this.save(staging, { project, undo: [], redo: [] });
    await rename(staging, dir);
    return project;
  }
  mutate(id, revision, change, { history = false } = {}) {
    const dir = this.dir(id);
    const run = (this.pending.get(id) || Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const snapshot = await this.read(id);
        if (!Number.isSafeInteger(revision) || snapshot.project.revision !== revision)
          throw fail('工程已变更，请刷新后重试。', 409);
        const next = boundedNavigation(await change(snapshot));
        if (!history) assertUnlocked(snapshot.project, next);
        next.revision = revision + 1;
        next.canUndo = snapshot.undo.length > 0;
        next.canRedo = snapshot.redo.length > 0;
        snapshot.project = next;
        await this.save(dir, snapshot);
        return next;
      });
    this.pending.set(id, run);
    const clear = () => {
      if (this.pending.get(id) === run) this.pending.delete(id);
    };
    run.then(clear, clear);
    return run;
  }
  assetPath(project, asset) {
    if (!project.assets.some((a) => a.id === asset.id) || !validId(asset.id))
      throw fail('素材不属于当前工程。');
    const name = path.basename(asset.url);
    if (!new RegExp('^' + asset.id + '(?:-[0-9a-f-]{36})?\\.[a-z0-9]{2,5}$').test(name))
      throw fail('素材路径无效。');
    return path.join(this.dir(project.id), 'media', name);
  }
}
export function recordUndo(snapshot) {
  const { width, height, fps, clips } = snapshot.project;
  snapshot.undo = snapshot.undo.map((entry) =>
    Array.isArray(entry) ? { width, height, fps, clips: entry } : entry
  );
  snapshot.undo.push({
    width,
    height,
    fps,
    trackStates: snapshot.project.trackStates || {},
    board: snapshot.project.board || { cards: [] },
    markers: snapshot.project.markers || [],
    inOut: snapshot.project.inOut ?? null,
    clips: structuredClone(clips),
  });
  if (snapshot.undo.length > 50) snapshot.undo.shift();
  snapshot.redo = [];
}
