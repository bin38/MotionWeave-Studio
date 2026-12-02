import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, writeFile, rename, readdir, rm, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { validId, fail } from '../store.mjs';
const run = promisify(execFile);
const script = fileURLToPath(new URL('./restore-sources.py', import.meta.url));
async function digest(file) {
  const h = createHash('sha256');
  for await (const b of createReadStream(file)) h.update(b);
  return h.digest('hex');
}

export async function bundleProject({ store, project, directory, benches }) {
  const stage = await mkdtemp(path.join(directory, '.bundle-'));
  try {
    const data = path.join(stage, 'package');
    await mkdir(data);
    // Only copy application media and timeline data. Project-local credentials,
    // assistant conversations and skills are intentionally outside this format.
    const assets = [];
    await mkdir(path.join(data, 'assets'));
    const { copyFile } = await import('node:fs/promises');
    for (const [i, a] of project.assets.entries()) {
      const file = 'assets/media-' + String(i + 1).padStart(4, '0') + path.extname(a.url);
      await copyFile(store.assetPath(project, a), path.join(data, file));
      assets.push({
        id: a.id,
        name: a.name,
        kind: a.kind,
        file,
        ...(a.recipe ? { recipe: a.recipe } : {}),
        ...(a.workbenchId ? { workbenchId: a.workbenchId } : {}),
      });
    }
    const manifest = {
      schemaVersion: 1,
      name: project.name,
      width: project.width,
      height: project.height,
      fps: project.fps,
      clips: project.clips,
      board: project.board || { cards: [] },
      markers: project.markers || [],
      inOut: project.inOut || null,
      trackStates: project.trackStates || {},
      assets,
      workspaces: [],
    };
    const dir = path.join(data, 'native');
    await mkdir(dir);
    for (const w of (await benches.list(project.id)).workbenches) {
      const dest = path.join(dir, w.id);
      await mkdir(dest);
      await benches.snapshot(project.id, w.id, dest);
      const files = [];
      async function walk(rel) {
        for (const entry of await readdir(path.join(dest, rel), { withFileTypes: true })) {
          const child = path.posix.join(rel, entry.name);
          if (entry.isDirectory()) {
            await walk(child);
            continue;
          }
          const file = path.join(dest, child);
          files.push({ path: child, bytes: (await stat(file)).size, sha256: await digest(file) });
        }
      }
      await walk('');
      manifest.workspaces.push({ id: w.id, engine: w.engine, name: w.name, revision: w.revision, files });
    }
    await writeFile(path.join(data, 'motionweave.json'), JSON.stringify(manifest));
    const filename = 'motionweave-project.zip',
      file = path.join(directory, filename);
    // The restore API enforces the same uncompressed budget.
    const sizes = await Promise.all(assets.map((a) => stat(path.join(data, a.file)).then((s) => s.size)));
    const total = manifest.workspaces.reduce(
      (n, w) => n + w.files.reduce((s, f) => s + f.bytes, 0),
      sizes.reduce((a, b) => a + b, 0)
    );
    if (
      total > 512 * 1024 * 1024 ||
      Buffer.byteLength(JSON.stringify(manifest)) > 2 * 1024 * 1024 ||
      manifest.workspaces.length > 64
    )
      throw fail('该工程超过单个可恢复包的大小上限，请分别归档原生副本。', 413);
    await run('zip', ['-qr', '-1', file, '.'], { cwd: data, timeout: 300000 });
    return { file, filename };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export async function restoreWorkspaces(zip, stage, manifest, project, remap, inflated) {
  if (!manifest.workspaces?.length) return;
  if (!Array.isArray(manifest.workspaces) || manifest.workspaces.length > 64)
    throw fail('原生工程清单无效。');
  const seen = new Set(),
    branches = new Map();
  for (const m of manifest.workspaces) {
    if (
      !m ||
      !validId(m.id) ||
      seen.has(m.id) ||
      !['openfilm', 'openmotion', 'editroom'].includes(m.engine) ||
      typeof m.name !== 'string' ||
      m.name.length > 180 ||
      !Array.isArray(m.files) ||
      m.files.length > 4800
    )
      throw fail('原生工程条目无效。');
    seen.add(m.id);
    branches.set(m.id, randomUUID());
  }
  const spec = manifest.workspaces.map((m) => ({ ...m, newId: branches.get(m.id) }));
  const specFile = path.join(stage, '.source-import.json');
  await writeFile(specFile, JSON.stringify(spec), { mode: 0o600 });
  try {
    await run('python3', ['-I', '-S', script, zip, stage, specFile, String(512 * 1024 * 1024 - inflated)], {
      timeout: 300000,
      maxBuffer: 256 * 1024,
    });
  } catch {
    throw fail('原生源文件缺失、校验不符、含禁用路径或解压超限。');
  } finally {
    await rm(specFile, { force: true });
  }
  for (const w of spec) {
    const dir = path.join(stage, 'workbenches', w.newId);
    await writeFile(
      path.join(dir, 'workspace.json'),
      JSON.stringify({
        id: w.newId,
        engine: w.engine,
        name: w.name,
        revision: 0,
        createdAt: Date.now(),
        trustRequired: true,
      }),
      { mode: 0o600 }
    );
    if (w.engine === 'openmotion')
      await writeFile(
        path.join(dir, 'workspace', 'projects.json'),
        JSON.stringify({ activeId: 'project', projects: [{ id: 'project', title: w.name }] })
      );
  }
  for (const a of manifest.assets) {
    if (a.workbenchId && branches.has(a.workbenchId)) {
      const dest = project.assets.find((item) => item.id === remap.get(a.id));
      dest.workbenchId = branches.get(a.workbenchId);
    }
  }
}
