import { execFile } from 'node:child_process';
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
} from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { fail } from '../store.mjs';

const exec = promisify(execFile);
const studio = fileURLToPath(new URL('../../', import.meta.url));
const worker = path.join(studio, 'scripts/materialize-template.mjs');
const validId = /^[\w-]{1,150}$/;
const categories = ['editable', 'reference', 'registry'];
let cached;
const configRoot = () => {
  const root = process.env.MOTIONWEAVE_OPENMOTION_ROOT || path.join(studio, 'upstream', 'OpenMotion');
  if (!path.isAbsolute(root)) throw fail('OpenMotion 源码路径须为绝对路径。');
  return root;
};
function source(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : undefined;
  } catch {
    return undefined;
  }
}
async function data(root, relative, max = 2 * 1024 * 1024) {
  const name = path.join(root, relative);
  if ((await realpath(name)) !== name) throw fail('OpenMotion 目录元数据不能是链接。');
  const file = await lstat(name);
  if (!file.isFile() || file.size > max) throw fail('OpenMotion 模板目录元数据超过上限。');
  return JSON.parse(await readFile(name, 'utf8'));
}
function safeRelative(value) {
  return (
    typeof value === 'string' &&
    value.length < 512 &&
    !/[\\:\x00-\x1f]/.test(value) &&
    !path.isAbsolute(value) &&
    value
      .split('/')
      .every(
        (p) =>
          p &&
          !p.startsWith('.') &&
          !/^(skills?|agents?|node_modules|SKILL\.md|AGENTS\.md|CLAUDE\.md)$/i.test(p)
      )
  );
}
export function checkPackageFiles(files) {
  if (!Array.isArray(files) || !files.length || files.length > 1500)
    throw fail('模板没有可复制的文件清单。', 422);
  const targets = new Set();
  for (const f of files) {
    const target = f.target ?? f.path;
    if (!safeRelative(target) || !safeRelative(f.path) || targets.has(target))
      throw fail('模板文件路径不受支持。', 422);
    targets.add(target);
  }
  if (!targets.has('index.html')) throw fail('此条目仅提供参考，缺少可编辑的原生 index.html。', 422);
}
async function checkBuiltin(root, id, manifest) {
  checkPackageFiles(manifest.files);
  const sourceRoot = path.join(root, 'template-library', id);
  for (const { path: relative } of manifest.files) {
    const file = path.join(sourceRoot, relative);
    if ((await realpath(file)) !== file) throw fail('模板包含指向源目录之外的链接。', 422);
    const info = await lstat(file);
    if (!info.isFile()) throw fail('内置模板所需文件未检出。', 422);
    if (info.size <= 1024) {
      const header = await readFile(file);
      if (header.includes(Buffer.from('https://git-lfs.github.com/spec/v1')))
        throw fail('内置模板所需的大文件仅有 Git LFS 指针。', 422);
    }
  }
}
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

async function repositoryCatalog() {
  const root = await realpath(configRoot()).catch(() => {
    throw fail('请检出 OpenMotion 子模块或配置 MOTIONWEAVE_OPENMOTION_ROOT。', 503);
  });
  const combined = new Map();
  try {
    const builtins = await readdir(path.join(root, 'template-library'), { withFileTypes: true });
    for (const dir of builtins.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!dir.isDirectory() || !validId.test(dir.name)) continue;
      const id = dir.name,
        manifest = await data(root, 'template-library/' + id + '/registry-item.json');
      if (manifest.name !== id) throw fail('OpenMotion 内置模板标识不一致。');
      let problem;
      try {
        await checkBuiltin(root, id, manifest);
      } catch (e) {
        problem = e.code === 'ENOENT' ? '所需源文件未检出。' : e.message;
      }
      combined.set(id, {
        id,
        title: manifest.title || id,
        description: manifest.description || '',
        category: 'editable',
        collection: 'builtin',
        sourceUrl:
          'https://github.com/nexu-io/openmotion/tree/64fab318d42d089e55f5485c98f388710daf22df/template-library/' +
          id,
        canApply: !problem,
        reason: problem,
      });
    }
    const catalog = 'library/templates/catalog/';
    const index = await data(root, catalog + 'catalog.json');
    if (!Array.isArray(index.templateIds) || index.templateIds.length > 5000)
      throw fail('模板目录格式无效。');
    // Metadata only; the upstream TEMPLATE/Motion documents, plugins and agent instructions are never loaded here.
    for (let i = 0; i < index.templateIds.length; i += 16) {
      const records = await Promise.all(
        index.templateIds.slice(i, i + 16).map(async (id) => {
          if (!validId.test(id)) throw fail('模板目录条目标识无效。');
          const record = await data(root, catalog + id + '/template.json');
          if (record.entry?.templateId !== id || record.templateId !== id)
            throw fail('模板目录条目标识不一致。');
          const entry = { ...record.entry, ...record.locales?.['zh-CN'] },
            o = entry.original || {};
          // Optional timing metadata cannot make an otherwise valid visual reference disappear.
          const narrative = await data(root, catalog + id + '/source/timeline.json', 128 * 1024).then(
            readNarrativeStages,
            () => null
          );
          let canApply = false;
          if (entry.files?.some((f) => f.path === 'index.html')) {
            try {
              checkPackageFiles(entry.files);
              canApply = true;
            } catch {
              /* display as reference */
            }
          }
          return {
            id,
            title: o.templateName || id,
            description: o.summary || o.category || '',
            category: canApply ? 'editable' : 'reference',
            collection: 'catalog',
            narrative,
            sourceUrl: source(o.sourceUrl),
            canApply,
            reason: canApply ? undefined : '随库参考材料；此版本缺少可直接复制的原生工程入口。',
          };
        })
      );
      for (const entry of records) if (!combined.has(entry.id)) combined.set(entry.id, entry);
    }
    const legacy = await data(root, 'web/catalog/hyperframes.json');
    if (!Array.isArray(legacy.entries) || legacy.entries.length > 10000) throw fail('参考目录格式无效。');
    for (const e of legacy.entries) {
      if (!validId.test(e.id) || combined.has(e.id)) continue;
      const registry = !['reference', 'moment'].includes(e.collection);
      combined.set(e.id, {
        id: e.id,
        title: e.title,
        description: e.description || '',
        category: registry ? 'registry' : 'reference',
        collection: e.collection,
        sourceUrl: source(e.sourceUrl),
        canApply: false,
        reason: registry ? '组件或范例出处，可在上游查看。' : '仅提供样片参考。',
        tags: Array.isArray(e.tags) ? e.tags : undefined,
      });
    }
    return Array.from(combined.values());
  } catch (e) {
    if (e.status) throw e;
    throw fail('无法读取完整的 OpenMotion 本地模板目录，请检查子模块版本与文件。', 503);
  }
}
async function entries() {
  const root = configRoot();
  if (cached && cached.root === root && Date.now() < cached.until) return cached.result;
  const result = repositoryCatalog();
  cached = { root, result, until: Date.now() + 60000 };
  try {
    return await result;
  } catch (e) {
    if (cached?.result === result) cached = undefined;
    throw e;
  }
}
export async function listTemplates({ query = '', category, offset = 0, limit = 24 } = {}) {
  if (query == null) query = '';
  if (category === 'all' || category === '') category = undefined;
  offset = Number(offset);
  limit = Number(limit);
  if (
    typeof query !== 'string' ||
    query.length > 200 ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    (category && !categories.includes(category))
  )
    throw fail('模板查询参数无效。');
  const all = await entries(),
    search = query.trim().toLowerCase();
  const filtered = all.filter(
    (item) =>
      (!category || item.category === category) &&
      (!search ||
        [item.title, item.description, item.id, item.collection, ...(item.tags || [])]
          .join(' ')
          .toLowerCase()
          .includes(search))
  );
  const items = filtered.slice(offset, offset + limit).map(({ narrative, ...item }) => ({
    ...item,
    canStoryboard: Boolean(narrative?.length),
    stageCount: narrative?.length || 0,
  }));
  return {
    items,
    total: filtered.length,
    nextOffset: offset + items.length < filtered.length ? offset + items.length : null,
    catalogTotal: all.length,
    storyboardTotal: all.filter((e) => e.narrative?.length).length,
    stats: Object.fromEntries(categories.map((k) => [k, all.filter((e) => e.category === k).length])),
  };
}
export async function storyboardTemplate(id) {
  if (typeof id !== 'string' || !validId.test(id)) throw fail('请选择有效的参考条目。');
  const entry = (await entries()).find((row) => row.id === id);
  if (!entry) throw fail('参考条目不存在。', 404);
  if (!entry.narrative?.length) throw fail('此参考没有可校验的完整阶段时码。', 422);
  const { narrative, ...item } = entry;
  return { item, stages: narrative };
}
async function verifyMaterialized(stage) {
  let count = 0;
  async function visit(folder) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (++count > 3000) throw fail('物化的工程文件过多。', 422);
      const file = path.join(folder, entry.name);
      const rel = path.relative(stage, file).split(path.sep).join('/');
      if (!safeRelative(rel) || entry.isSymbolicLink())
        throw fail('模板包含工作区外部链接或 Agent 配置。', 422);
      if (entry.isDirectory()) {
        await visit(file);
        continue;
      }
      const st = await lstat(file);
      if (!st.isFile()) throw fail('模板包含非普通文件。', 422);
      if (
        st.size <= 1024 &&
        (await readFile(file)).includes(Buffer.from('https://git-lfs.github.com/spec/v1'))
      )
        throw fail('模板素材仍是 Git LFS 指针，无法交付为完整工程。', 422);
    }
  }
  await visit(stage);
}
export async function materializeTemplate({ id, directory, workspaceDirectory }) {
  if (!validId.test(id || '') || typeof id !== 'string') throw fail('请选择有效模板。');
  const item = (await entries()).find((e) => e.id === id);
  if (!item) throw fail('模板不存在。', 404);
  if (!item.canApply) throw fail(item.reason || '该条目不能直接创建可编辑工程。', 422);
  if (!path.isAbsolute(directory) || !path.isAbsolute(workspaceDirectory))
    throw fail('模板目标须为工作台提供的绝对路径。');
  const dest = path.resolve(directory),
    space = path.resolve(workspaceDirectory);
  const st = await lstat(dest);
  if (!st.isDirectory() || st.isSymbolicLink() || (await readdir(dest)).length)
    throw fail('模板只能写入新建的空目录。', 409);
  await mkdir(space, { recursive: true, mode: 0o700 });
  const profile = await mkdtemp(path.join(space === dest ? path.dirname(dest) : space, '.template-profile-'));
  const stage = await mkdtemp(path.join(path.dirname(dest), '.template-output-'));
  try {
    const args = [
      '--experimental-strip-types',
      worker,
      await realpath(configRoot()),
      id,
      stage,
      profile,
      studio,
      item.collection,
    ];
    try {
      await exec(process.execPath, args, {
        cwd: profile,
        env: {
          PATH: process.env.PATH,
          HOME: profile,
          USERPROFILE: profile,
          XDG_CONFIG_HOME: profile,
          CODEX_HOME: path.join(profile, 'codex'),
          CLAUDE_CONFIG_DIR: path.join(profile, 'claude'),
          MOTION_DATA_DIR: profile,
          MOTION_TEMPLATE_SOURCE: 'repository',
          HYPERFRAMES_SKIP_SKILLS: '1',
          DO_NOT_TRACK: '1',
          LANG: 'en_US.UTF-8',
          ...(process.platform === 'win32'
            ? { SystemRoot: process.env.SystemRoot, TEMP: profile, TMP: profile }
            : { TMPDIR: profile }),
        },
        timeout: 120000,
        maxBuffer: 65536,
      });
    } catch (e) {
      throw fail(
        'OpenMotion 模板创建失败。' +
          (String(e.stderr || '')
            .split('\n')
            .find((s) => s.startsWith('模板：'))
            ?.slice(3, 280) || '请检查源码、Node 版本、npm 依赖和 LFS 素材。'),
        422
      );
    }
    await lstat(path.join(stage, 'index.html'));
    await verifyMaterialized(stage);
    await rmdir(dest); // fails if another writer populated the destination
    try {
      await rename(stage, dest);
    } catch (e) {
      await mkdir(dest, { recursive: true });
      throw e;
    }
    return { id, title: item.title };
  } finally {
    await rm(stage, { recursive: true, force: true });
    await rm(profile, { recursive: true, force: true });
  }
}
