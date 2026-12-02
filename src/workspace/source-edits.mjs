import { constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readdir, realpath, rename, rm } from 'node:fs/promises';
import osPath from 'node:path';
import { fail } from '../store.mjs';

const maxFile = 1024 * 1024,
  maxListed = 1200,
  maxVisited = 12000,
  maxScanned = 64 * 1024 * 1024;
const types = new Set(['.html', '.htm', '.css', '.js', '.mjs', '.json', '.svg', '.srt', '.vtt']);
const omittedDirs = new Set([
  'node_modules',
  'vendor',
  'vendors',
  'third_party',
  'third-party',
  'plugins',
  'skills',
  'skill',
  'agents',
  'profile',
  'profiles',
  'workspace-history',
  'source-history',
  'keys',
  'secrets',
  'private',
  'auth',
  'cache',
  'dist',
  'build',
  'renders',
  'exports',
  'scripts-bin',
  'bin',
  'node',
]);
const reserved = new Set([
  'hyperframes.json',
  'motionweave.json',
  'motionweave-room-map.json',
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'registry-item.json',
  'tsconfig.json',
  'jsconfig.json',
  'manifest.json',
  'launch.json',
  'tasks.json',
  'projects.json',
  'settings.json',
  'engines.json',
  'server.js',
  'server.mjs',
  'cli.js',
  'cli.mjs',
]);
const queue = new Map();
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const goodHash = (h) => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h);

function safeName(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 512 ||
    /[\\:\x00-\x1f\x7f]/.test(value) ||
    osPath.isAbsolute(value)
  )
    return false;
  const parts = value.normalize('NFKC').toLowerCase().split('/');
  if (parts.length > 16 || parts.some((p) => !p || p.startsWith('.') || p === '..' || omittedDirs.has(p)))
    return false;
  const name = parts.at(-1);
  return (
    types.has(osPath.extname(name)) &&
    !reserved.has(name) &&
    !/(?:^|[._-])(?:config(?:uration)?|settings|credentials?|auth(?:entication)?|tokens?|keys?|secrets?|passwords?|accounts?|sessions?|cookies?|skills?|agents?|claude|codex)(?:[._-]|$)/i.test(
      name
    ) &&
    !/(?:\.min\.(?:js|mjs|css)|\.(?:config|lock)\.(?:js|mjs|json)|^(?:gsap|three)(?:[.-]|$))/i.test(name)
  );
}
function textFrom(bytes) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw fail('该文件不是可编辑的 UTF-8 文本。', 415);
  }
  if (
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(text) ||
    /^version https:\/\/git-lfs\.github\.com\/spec\/v1\r?$/m.test(text)
  )
    throw fail('二进制文件或 LFS 占位不能通过源码编辑器修改。', 415);
  if (
    /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{24,}|gh[pousr]_[A-Za-z0-9]{22,}|github_pat_[A-Za-z0-9_]{30,})\b|["']?(?:api[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|private[_-]?key|authorization)["']?\s*[:=]\s*["'][^"'\s]{12,}/i.test(
      text
    )
  )
    throw fail('可能包含凭证的内容不能在源码面板读取或保存。', 403);
  return text;
}
async function rootOf(root) {
  if (typeof root !== 'string' || !osPath.isAbsolute(root)) throw fail('缺少托管源目录。');
  const s = await lstat(root);
  if (!s.isDirectory() || s.isSymbolicLink()) throw fail('原生源目录无效。', 403);
  return realpath(root);
}
async function locate(root, rel) {
  if (!safeName(rel)) throw fail('请选择当前工作区内允许编辑的镜头文本。', 403);
  let file = root;
  for (const part of rel.split('/')) {
    file = osPath.join(file, part);
    const s = await lstat(file).catch((e) => {
      if (e.code === 'ENOENT') throw fail('源文件不存在。', 404);
      throw e;
    });
    if (s.isSymbolicLink()) throw fail('不能编辑符号链接。', 403);
  }
  if ((await realpath(file)) !== file) throw fail('源文件已移出托管目录。', 403);
  return file;
}
async function readExisting(root, rel) {
  const file = await locate(root, rel);
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1) throw fail('只允许编辑单链接的普通源文件。', 403);
    if (info.size > maxFile) throw fail('单个源文件上限为 1 MiB。', 413);
    const bytes = await handle.readFile();
    if (bytes.length > maxFile) throw fail('源文件读取时超过上限。', 413);
    return {
      path: rel,
      text: textFrom(bytes),
      hash: digest(bytes),
      mode: info.mode & 0o777,
      size: bytes.length,
      file,
      ino: info.ino,
      dev: info.dev,
    };
  } finally {
    await handle.close();
  }
}
export async function sourceList({ rootDirectory }) {
  const root = await rootOf(rootDirectory),
    files = [];
  let visited = 0,
    total = 0,
    truncated = false;
  async function scan(dir, parts) {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name)
    )) {
      if (++visited > maxVisited || files.length >= maxListed || total > maxScanned) {
        truncated = true;
        return;
      }
      const simple = entry.name.normalize('NFKC').toLowerCase();
      if (simple.startsWith('.') || omittedDirs.has(simple) || entry.isSymbolicLink()) continue;
      const next = [...parts, entry.name],
        rel = next.join('/');
      if (entry.isDirectory()) {
        if (next.length < 16 && (await realpath(osPath.join(root, rel))) === osPath.join(root, rel))
          await scan(osPath.join(root, rel), next);
        continue;
      }
      if (!entry.isFile() || !safeName(rel)) continue;
      try {
        const info = await lstat(osPath.join(root, rel));
        if (info.size > maxFile) continue;
        total += info.size;
        if (total > maxScanned) {
          truncated = true;
          return;
        }
        const item = await readExisting(root, rel);
        files.push({ path: rel, size: item.size });
      } catch (e) {
        if (![403, 404, 413, 415].includes(e.status) && !['ENOENT', 'ELOOP'].includes(e.code)) throw e;
      }
    }
  }
  await scan(root, []);
  return { files, truncated };
}
export async function sourceRead({ rootDirectory, path }) {
  const row = await readExisting(await rootOf(rootDirectory), path);
  return { path: row.path, text: row.text, hash: row.hash };
}
function track(key, change) {
  const next = (queue.get(key) || Promise.resolve()).catch(() => {}).then(change);
  queue.set(key, next);
  const clear = () => {
    if (queue.get(key) === next) queue.delete(key);
  };
  next.then(clear, clear);
  return next;
}
async function histRoot(root, selectedRoot, configured, rel, create) {
  const selected =
    configured ||
    osPath.join(osPath.dirname(selectedRoot), '.motionweave-source-history-' + digest(root).slice(0, 16));
  if (!osPath.isAbsolute(selected)) throw fail('源码历史目录无效。');
  const target = osPath.resolve(selected);
  let common = osPath.resolve(selectedRoot);
  while (target !== common && !target.startsWith(common + osPath.sep)) {
    const up = osPath.dirname(common);
    if (common === up) throw fail('历史目录须位于同一托管工作空间。');
    common = up;
  }
  let current = await realpath(common);
  const suffix = osPath.relative(common, target).split(osPath.sep).filter(Boolean);
  const base = osPath.join(current, ...suffix);
  if (base === root || base.startsWith(root + osPath.sep) || root.startsWith(base + osPath.sep))
    throw fail('源码历史必须位于源工程之外。');
  for (const part of [...suffix, digest(rel)]) {
    current = osPath.join(current, part);
    if (create)
      await mkdir(current, { mode: 0o700 }).catch((e) => {
        if (e.code !== 'EEXIST') throw e;
      });
    const s = await lstat(current);
    if (s.isSymbolicLink() || !s.isDirectory() || (await realpath(current)) !== current)
      throw fail('源码历史目录无效。', 403);
  }
  return current;
}
async function writeAtomic(file, bytes, mode, beforeRename) {
  const temp = osPath.join(osPath.dirname(file), '.mw-save-' + randomUUID());
  const h = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, mode);
  try {
    try {
      await h.writeFile(bytes);
      await h.chmod(mode);
      await h.sync();
    } finally {
      await h.close();
    }
    if (beforeRename) await beforeRename();
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}
function matches(current, wanted) {
  if (current.hash !== wanted) throw fail('原生文件已被其他编辑修改，请重新读取后再保存。', 409);
}
function validateText(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > maxFile)
    throw fail('源码必须是 1 MiB 内的 UTF-8 文本。', 413);
  const bytes = Buffer.from(text, 'utf8');
  if (textFrom(bytes) !== text) throw fail('源码包含无效的 Unicode 字符。');
  return bytes;
}
async function edit(options, restore) {
  const { rootDirectory, historyDirectory, path: rel, expectedHash } = options,
    root = await rootOf(rootDirectory);
  if (!goodHash(expectedHash)) throw fail('缺少有效的源码修订哈希。');
  if (!safeName(rel)) throw fail('不能编辑该路径。', 403);
  return track(osPath.join(root, rel), async () => {
    const original = await readExisting(root, rel);
    matches(original, expectedHash);
    let bytes;
    const dir = await histRoot(root, rootDirectory, historyDirectory, rel, !restore).catch((e) => {
      if (restore && e.code === 'ENOENT') throw fail('此文件没有可恢复的上一版本。', 404);
      throw e;
    });
    if (restore) {
      const recordFile = osPath.join(dir, expectedHash + '.json');
      let h;
      try {
        h = await open(recordFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      } catch (e) {
        if (e.code === 'ENOENT') throw fail('当前版本没有可恢复的上一版本。', 404);
        throw e;
      }
      try {
        const st = await h.stat();
        if (!st.isFile() || st.nlink !== 1 || st.size > maxFile * 6 + 2048) throw fail('历史记录无效。', 422);
        const rec = JSON.parse(await h.readFile('utf8'));
        bytes = validateText(rec.text);
        if (
          rec.path !== rel ||
          rec.root !== digest(root) ||
          rec.current !== expectedHash ||
          rec.previous !== digest(bytes)
        )
          throw fail('历史记录与当前源文件不匹配。', 422);
      } finally {
        await h.close();
      }
    } else bytes = validateText(options.text);
    const hash = digest(bytes);
    if (hash === expectedHash) return { path: rel, hash, previousHash: hash };
    // A recovery record is keyed by the version it can roll back. An interrupted
    // save never makes an unrelated backup valid for the still-current file.
    const record = JSON.stringify({
      root: digest(root),
      path: rel,
      current: hash,
      previous: original.hash,
      text: original.text,
    });
    await writeAtomic(osPath.join(dir, hash + '.json'), record, 0o600);
    await writeAtomic(original.file, bytes, original.mode, async () => {
      const again = await readExisting(root, rel);
      matches(again, expectedHash);
      if (again.ino !== original.ino || again.dev !== original.dev)
        throw fail('原生文件已被替换，请重新读取。', 409);
    });
    return { path: rel, hash, previousHash: original.hash };
  });
}
export const sourceWrite = (options) => edit(options, false);
export const sourceRestore = (options) => edit(options, true);
