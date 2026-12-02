import path from 'node:path';
import { readFile, writeFile, realpath } from 'node:fs/promises';
import { fail } from '../store.mjs';
export async function portableRoom(originalRoot, stage) {
  const filename = path.join(stage, 'Timeline.room');
  const doc = JSON.parse(await readFile(filename, 'utf8'));
  const root = await realpath(originalRoot);
  for (const a of doc.project?.assets || []) {
    const options = [a.relativePath, a.path].filter((x) => typeof x === 'string' && x);
    let found;
    for (const x of options) {
      const resolved = await realpath(path.resolve(root, x)).catch(() => null);
      if (resolved && resolved.startsWith(root + path.sep)) {
        found = path.relative(root, resolved).split(path.sep).join('/');
        break;
      }
    }
    if (!found)
      throw fail('原生素材「' + (a.name || '未命名') + '」位于工程外或已丢失，请先收集到该副本。', 422);
    a.path = found;
    a.relativePath = found;
    delete a.bookmark;
    delete a.playablePath;
  }
  delete doc.project.magicHistory;
  delete doc.project.exportDir;
  // A portable copy uses the media included in the source folder. A watched
  // folder/bookmark is machine-specific and must not follow the archive.
  delete doc.project.folders;
  delete doc.project.hiddenMedia;
  await writeFile(filename, JSON.stringify(doc, null, 2));
}
