// Internal worker. Called with an isolated profile only for an explicitly selected template.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { access, readFile } from 'node:fs/promises';
import { checkPackageFiles } from '../src/workspace/templates.mjs';
const [root, id, directory, profile, studio, collection] = process.argv.slice(2);
try {
  if (![root, directory, profile, studio].every((p) => p && path.isAbsolute(p)) || !/^[-\w]+$/.test(id))
    throw Error('参数无效');
  const runtime = await access(path.join(root, 'node_modules/gsap/dist/gsap.min.js')).then(
    () => root,
    () => studio
  );
  if (collection === 'builtin') {
    const { copyTemplate } = await import(pathToFileURL(path.join(root, 'template-library.ts')).href);
    const manifest = JSON.parse(
      await readFile(path.join(root, 'template-library', id, 'registry-item.json'), 'utf8')
    );
    checkPackageFiles(manifest.files);
    await copyTemplate(id, directory, runtime);
  } else if (collection === 'catalog') {
    const { TemplateCatalog } = await import(pathToFileURL(path.join(root, 'prism-templates.ts')).href);
    const catalog = new TemplateCatalog(profile, {
      source: 'repository',
      repositoryRoot: path.join(root, 'library/templates/catalog'),
      locale: 'zh-CN',
    });
    const template = await catalog.get(id);
    checkPackageFiles(template.files);
    await catalog.copy(template, directory, runtime);
  } else throw Error('参考条目不能创建原生工程');
} catch (e) {
  console.error(
    '模板：' +
      String(e.message)
        .replace(/\s*\n.*/s, '')
        .slice(0, 250)
  );
  process.exitCode = 1;
}
