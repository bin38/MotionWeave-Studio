import { execFile, fork } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import {
  access,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { fail, validId } from '../store.mjs';
import { desktopAvailable } from './openfilm-desktop.mjs';
import { portableRoom } from './portable-room.mjs';
import { materializeTemplate } from './templates.mjs';
import { assertAssetReplacement } from './media-limits.mjs';
import { renderNativeWorkspace } from '../engines/workspace-render.mjs';
import { receiveAsset } from '../media.mjs';

const exec = promisify(execFile);
const worker = fileURLToPath(new URL('./editor-child.mjs', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));
const names = { editroom: 'Editroom', openfilm: 'OpenFilm Studio', openmotion: 'OpenMotion Studio' };
const macEditor = '/Applications/Editroom 简体中文.app';
const exists = (f) =>
  access(f).then(
    () => true,
    () => false
  );
function enginePath(engine) {
  if (engine === 'editroom') return macEditor;
  if (engine === 'openfilm') return path.join(root, 'node_modules', 'openfilm');
  if (engine === 'openmotion')
    return process.env.MOTIONWEAVE_OPENMOTION_ROOT || path.join(root, 'upstream', 'OpenMotion');
  throw fail('没有此原生工作台。');
}
async function available(engine) {
  const base = enginePath(engine);
  if (engine === 'editroom') return process.platform === 'darwin' && (await exists(base));
  if (engine === 'openfilm') return exists(path.join(base, 'studio/ui/dist/index.html'));
  return (
    path.isAbsolute(base) &&
    (await exists(path.join(base, 'studio/build/index.html'))) &&
    (await exists(path.join(base, 'node_modules/hyperframes/bin/hyperframes.mjs')))
  );
}
function folder(store, id, wid) {
  if (!validId(wid)) throw fail('原生工作区不存在。', 404);
  return path.join(store.dir(id), 'workbenches', wid);
}
function source(wdir, engine) {
  return path.join(wdir, ...(engine === 'openmotion' ? ['workspace', 'project'] : ['source']));
}
async function descriptor(dir) {
  try {
    return JSON.parse(await readFile(path.join(dir, 'workspace.json'), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') throw fail('原生工作区不存在。', 404);
    throw e;
  }
}
async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((r) => server.close(r));
  return port;
}
async function publicDescriptor(m) {
  const ok = await available(m.engine);
  return { ...m, openAvailable: ok, reason: ok ? null : '此设备需要安装并配置对应的原生 Studio。' };
}
const forbidden = new Set([
  '.git',
  '.codex',
  '.agents',
  '.claude',
  'skills',
  'node_modules',
  '.env',
  '.env.local',
  '.mcp.json',
  'auth.json',
  'credentials.json',
  'agents.md',
  'claude.md',
  'skill.md',
  'exports',
  'renders',
]);
async function sourcesOnly(sourceRoot, target) {
  const realRoot = await realpath(sourceRoot);
  const buffer = Buffer.allocUnsafe(128 * 1024);
  let count = 0,
    size = 0;
  async function walk(rel) {
    const current = path.join(realRoot, rel);
    if ((await realpath(current)) !== current) throw fail('源目录已重定向，请检查链接。');
    for (const ent of await readdir(current, { withFileTypes: true })) {
      if (forbidden.has(ent.name.toLowerCase()) || /^\.env(?:\.|$)/.test(ent.name)) continue;
      if (ent.name.startsWith('.') && ent.name !== '.hyperframes') continue;
      if (rel === '.hyperframes' && !['studio-manual-edits.json', 'studio-motion.json'].includes(ent.name))
        continue;
      const sub = path.join(rel, ent.name),
        file = path.join(realRoot, sub),
        dest = path.join(target, sub);
      if (ent.isSymbolicLink()) throw fail('源工程含符号链接。请先将引用的文件复制进工程。');
      if (++count > 10000) throw fail('源工程文件数量超过归档上限。', 413);
      if (ent.isDirectory()) {
        await mkdir(dest);
        await walk(sub);
      } else if (ent.isFile()) {
        if ((await realpath(file)) !== file) throw fail('源文件路径已变化，请重试。');
        const input = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
        try {
          const info = await input.stat();
          if (!info.isFile()) throw fail('源文件类型发生变化。');
          if ((size += info.size) > 2 * 1024 ** 3) throw fail('源工程归档超过 2 GiB。', 413);
          const output = await open(dest, 'wx', 0o600);
          try {
            let pos = 0;
            while (pos < info.size) {
              const { bytesRead } = await input.read(
                buffer,
                0,
                Math.min(buffer.length, info.size - pos),
                pos
              );
              if (!bytesRead) throw fail('源文件在归档时被截短。', 409);
              await output.writeFile(buffer.subarray(0, bytesRead));
              pos += bytesRead;
            }
          } finally {
            await output.close();
          }
          const after = await input.stat();
          if (info.size !== after.size || info.mtimeMs !== after.mtimeMs)
            throw fail('原生编辑器正在写入文件，待保存完成后重试。', 409);
        } finally {
          await input.close();
        }
      }
    }
  }
  await walk('');
}
export class Workbenches {
  constructor({ store, renderer, openfilmBin }) {
    this.store = store;
    this.renderer = renderer;
    this.openfilmBin = openfilmBin;
    this.sessions = new Map();
  }
  async info(id, wid) {
    const dir = folder(this.store, id, wid),
      meta = await descriptor(dir);
    return { meta, sourceDirectory: source(dir, meta.engine) };
  }
  async renderReturn(project, wid, revision, signal) {
    if (project.revision !== revision) throw fail('工程版本已变化，请刷新后重试。', 409);
    const { meta, sourceDirectory } = await this.info(project.id, wid);
    if (meta.trustRequired) throw fail('请先复核并信任此副本的源码。', 403);
    const dir = await mkdtemp(path.join(this.store.dir(project.id), '.native-render-'));
    try {
      const snapshot = path.join(dir, 'snapshot'),
        out = path.join(dir, 'output');
      await mkdir(snapshot);
      await mkdir(out);
      await this.snapshot(project.id, wid, snapshot);
      const r = await renderNativeWorkspace({
        engine: meta.engine,
        sourceDirectory: snapshot,
        directory: out,
        signal,
      });
      const stream = createReadStream(r.file);
      stream.headers = { 'content-length': String((await lstat(r.file)).size) };
      return await this.returned(stream, project, wid, revision, meta.engine + '-成片.mp4');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  async snapshot(id, wid, dest) {
    const { sourceDirectory, meta } = await this.info(id, wid);
    await sourcesOnly(sourceDirectory, dest);
    if (meta.engine === 'editroom') await portableRoom(sourceDirectory, dest);
  }
  async trust(id, wid) {
    const dir = folder(this.store, id, wid),
      meta = await descriptor(dir);
    if (meta.trustRequired) {
      const tmp = path.join(dir, '.trust-' + randomUUID());
      await writeFile(tmp, JSON.stringify({ ...meta, trustRequired: false }), { flag: 'wx', mode: 0o600 });
      await rename(tmp, path.join(dir, 'workspace.json'));
    }
    return { workbench: await publicDescriptor({ ...meta, trustRequired: false }) };
  }
  async list(id) {
    const base = path.join(this.store.dir(id), 'workbenches');
    const entries = await readdir(base, { withFileTypes: true }).catch((e) => {
      if (e.code === 'ENOENT') return [];
      throw e;
    });
    const records = await Promise.all(
      entries
        .filter((e) => e.isDirectory() && validId(e.name))
        .map(async (e) => publicDescriptor(await descriptor(path.join(base, e.name))))
    );
    return {
      openfilmDesktop: await desktopAvailable(),
      workbenches: records.sort((a, b) => b.createdAt - a.createdAt),
      engines: await Promise.all(
        Object.entries(names).map(async ([id, name]) => ({ id, name, available: await available(id) }))
      ),
    };
  }
  async create(p, b) {
    const { engine, revision } = b;
    if (!Object.hasOwn(names, engine)) throw fail('未知原生引擎。');
    if (revision !== p.revision) throw fail('工程已变化，请刷新。', 409);
    const wid = randomUUID(),
      base = path.join(this.store.dir(p.id), 'workbenches');
    await mkdir(base, { recursive: true, mode: 0o700 });
    const tmp = await mkdtemp(path.join(base, '.new-'));
    try {
      const build = path.join(tmp, 'build'),
        dest = source(tmp, engine);
      await mkdir(build);
      await mkdir(dest, { recursive: true });
      let template = null;
      if (b.templateId !== undefined) {
        if (engine !== 'openmotion' || typeof b.templateId !== 'string' || b.templateId.length > 160)
          throw fail('请选择一个可创建原生工程的模板。');
        template = await materializeTemplate({
          id: b.templateId,
          directory: dest,
          workspaceDirectory: path.join(tmp, 'workspace'),
        });
      } else {
        const pack = await this.renderer({
          project: p,
          format: engine,
          directory: build,
          assetPath: (a) => this.store.assetPath(p, a),
          openfilmBin: this.openfilmBin,
        });
        // Generated here from validated project data; never unpack a client-supplied ZIP here.
        await exec('unzip', ['-q', pack.file, '-d', dest]);
      }
      await rm(build, { recursive: true });
      if (engine === 'openmotion') {
        await writeFile(
          path.join(tmp, 'workspace', 'projects.json'),
          JSON.stringify({
            activeId: 'project',
            projects: [{ id: 'project', title: template?.title || p.name, createdAt: Date.now() }],
          })
        );
      }
      const meta = {
        id: wid,
        engine,
        name: (template?.title || p.name) + ' · ' + names[engine],
        ...(template ? { templateId: template.id } : {}),
        revision: p.revision,
        createdAt: Date.now(),
      };
      await writeFile(path.join(tmp, 'workspace.json'), JSON.stringify(meta), { mode: 0o600 });
      await rename(tmp, folder(this.store, p.id, wid));
      return { workbench: await publicDescriptor(meta) };
    } finally {
      await rm(tmp, { force: true, recursive: true });
    }
  }
  async open(id, wid) {
    const dir = folder(this.store, id, wid),
      meta = await descriptor(dir),
      engine = meta.engine,
      src = source(dir, engine);
    if (meta.trustRequired) throw fail('请先复核并信任此副本的源码。', 403);
    if (!(await available(engine))) throw fail('原生编辑器未安装或未指定可用的构建目录。', 503);
    if (engine === 'editroom') {
      await exec('/usr/bin/open', ['-a', macEditor, path.join(src, 'Timeline.room')]);
      return { opened: true, detail: '已打开此副本的原生时间轴。' };
    }
    const key = id + '/' + wid;
    if (this.sessions.has(key)) return this.sessions.get(key).ready;
    const session = {};
    this.sessions.set(key, session);
    session.ready = (async () => {
      const home = path.join(dir, 'profile'),
        temp = path.join(home, 'tmp');
      await mkdir(temp, { recursive: true, mode: 0o700 });
      const port = await freePort(),
        log = await open(path.join(dir, 'studio.log'), 'a', 0o600);
      const env = {
        PATH: process.env.PATH,
        LANG: 'en_US.UTF-8',
        HOME: home,
        CFFIXED_USER_HOME: home,
        USERPROFILE: home,
        XDG_CONFIG_HOME: path.join(home, 'config'),
        XDG_DATA_HOME: path.join(home, 'data'),
        XDG_CACHE_HOME: path.join(home, 'cache'),
        TMPDIR: temp,
        TEMP: temp,
        TMP: temp,
        CODEX_HOME: path.join(home, 'codex'),
        CLAUDE_CONFIG_DIR: path.join(home, 'claude'),
        OPENFILM_HOME: path.join(home, 'openfilm'),
        OPENFILM_STUDIO_PORT: String(port),
        OPENFILM_NO_BROWSER: '1',
        OPENFILM_NO_UPDATE_CHECK: '1',
        MOTION_DATA_DIR: path.join(dir, 'workspace'),
        DO_NOT_TRACK: '1',
        OPENMOTION_TELEMETRY: '0',
        HYPERFRAMES_SKIP_SKILLS: '1',
        HYPERFRAMES_NO_TELEMETRY: '1',
        PLAYWRIGHT_SKIP_BROWSER_GC: '1',
        PLAYWRIGHT_BROWSERS_PATH:
          process.env.MOTIONWEAVE_BROWSER_CACHE || path.join(root, '.motionweave', 'browsers'),
      };
      if (process.env.MOTIONWEAVE_CHROME_BIN)
        env.HYPERFRAMES_BROWSER_PATH = process.env.MOTIONWEAVE_CHROME_BIN;
      if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot;
      let child;
      try {
        child = fork(worker, [engine, enginePath(engine), src, String(port)], {
          cwd: src,
          env,
          execArgv: [],
          stdio: ['ignore', log.fd, log.fd, 'ipc'],
          detached: process.platform !== 'win32',
        });
      } finally {
        await log.close();
      }
      session.child = child;
      child.once('exit', () => {
        if (this.sessions.get(key) === session) this.sessions.delete(key);
      });
      try {
        const [m] = await Promise.race([
          once(child, 'message'),
          once(child, 'exit').then(() => {
            throw fail('原生编辑器提前退出。', 503);
          }),
          new Promise((_, reject) => {
            session.timer = setTimeout(() => reject(fail('原生编辑器启动超时。', 503)), 90000);
            session.timer.unref();
          }),
        ]);
        if (m.error) throw fail(m.error, 503);
        const url = new URL(m.url);
        if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname))
          throw fail('原生地址无效。', 503);
        return { opened: true, url: url.href, detail: '已打开独立原生工程' };
      } catch (e) {
        child.kill('SIGTERM');
        throw e;
      } finally {
        clearTimeout(session.timer);
      }
    })();
    try {
      return await session.ready;
    } catch (e) {
      if (this.sessions.get(key) === session) this.sessions.delete(key);
      throw e;
    }
  }
  async archive(id, wid) {
    const dir = folder(this.store, id, wid),
      m = await descriptor(dir);
    const outId = randomUUID(),
      out = path.join(this.store.dir(id), 'exports', outId);
    await mkdir(out, { recursive: true, mode: 0o700 });
    const stage = await mkdtemp(path.join(out, '.source-'));
    try {
      await this.snapshot(id, wid, stage);
      const filename = m.engine + '-source.zip';
      await exec('zip', ['-qr', '-1', path.join(out, filename), '.'], { cwd: stage, timeout: 300000 });
      return { url: '/api/projects/' + id + '/exports/' + outId + '/' + filename, filename };
    } catch (e) {
      await rm(out, { recursive: true, force: true });
      throw e;
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
  async returned(req, p, wid, revision, name) {
    if (revision !== p.revision) throw fail('工程版本已变化，请刷新。', 409);
    const m = await descriptor(folder(this.store, p.id, wid));
    if (p.assets.length >= 128 && !p.assets.some((a) => a.workbenchId === wid)) throw fail('工程素材已满。');
    const asset = await receiveAsset(req, this.store, p, name);
    try {
      if (asset.kind !== 'video') throw fail('请选取原生编辑器导出的视频。');
      return await this.store.mutate(p.id, revision, async (s) => {
        const prev = s.project.assets.find((a) => a.workbenchId === wid);
        const next = {
          ...asset,
          sourceFormat: m.engine,
          sourceEntry:
            m.engine === 'editroom' ? 'Timeline.room' : m.engine === 'openfilm' ? 'film.html' : 'index.html',
          workbenchId: wid,
        };
        if (!prev) return { ...s.project, assets: [...s.project.assets, next] };
        assertAssetReplacement(s, { ...asset, id: prev.id });
        const file = prev.id + '-' + asset.id + path.extname(asset.url),
          dest = path.join(this.store.dir(p.id), 'media', file);
        // Keep a new immutable media version; existing clips retain their asset ID.
        await copyFile(
          path.join(this.store.dir(p.id), 'media', path.basename(asset.url)),
          dest,
          constants.COPYFILE_FICLONE
        );
        next.id = prev.id;
        next.url = '/api/projects/' + p.id + '/media/' + file;
        await rm(path.join(this.store.dir(p.id), 'media', path.basename(asset.url)), { force: true });
        return { ...s.project, assets: s.project.assets.map((a) => (a.id === prev.id ? next : a)) };
      });
    } catch (e) {
      await rm(path.join(this.store.dir(p.id), 'media', path.basename(asset.url)), { force: true });
      throw e;
    }
  }
  async importRoom(id, wid) {
    const dir = folder(this.store, id, wid),
      m = await descriptor(dir);
    if (m.engine !== 'editroom') throw fail('此回流入口用于 Editroom 工程。');
    const { importRoom } = await import('./room-import.mjs');
    return importRoom({ store: this.store, rootDirectory: source(dir, m.engine), name: m.name + ' · 回流' });
  }
  stop() {
    for (const s of this.sessions.values()) s.child?.kill('SIGTERM');
  }
}
