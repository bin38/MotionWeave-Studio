import http from 'node:http';
import { constants, createReadStream } from 'node:fs';
import { access, mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applyEdit, installSkill, setSkills, skillCatalog } from './domain/index.mjs';
import { Store, fail, recordUndo, validId } from './store.mjs';
import { editBoard } from './domain/board.mjs';
import { authorCues } from './domain/captions.mjs';
import { importInstruction } from './domain/instructions.mjs';
import { editMarkers, changeRange, rangeProject } from './workspace/navigation.mjs';
import { inspectMedia, markAnalysis } from './workspace/analysis.mjs';
import { bundleProject } from './workspace/bundle.mjs';
import { embeddingPolicy } from './workspace/embedding.mjs';
import { listTemplates } from './workspace/templates.mjs';
import { GenerationBridge } from './workspace/generation.mjs';
import { assertAssetReplacement } from './workspace/media-limits.mjs';
import { applyStudioEdit } from './workspace/operations.mjs';
import { Workbenches } from './workspace/workbenches.mjs';
import { changeSettings, restoreTimeline, timelineSnapshot } from './workspace/settings.mjs';
import { restoreArchive } from './interchange.mjs';
import { receiveAsset } from './media.mjs';
import { planChat, providerFromEnv } from './chat.mjs';
import { exportProject } from './engines/index.mjs';

import { AssistantRuns, bindReference } from './assistant/runs.mjs';
import {
  attachmentTypes,
  uploadAttachment,
  openAttachment,
  destroyAttachment,
} from './assistant/attachments.mjs';
import { cliStatus } from './assistant/cli.mjs';
const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const appPath = '/Applications/Editroom 简体中文.app';
async function executable(file) {
  return (
    path.isAbsolute(file) &&
    (await access(file, constants.X_OK).then(
      () => true,
      () => false
    ))
  );
}
const canOpenEditroom = async () =>
  process.platform === 'darwin' &&
  (await access(appPath).then(
    () => true,
    () => false
  ));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.zip': 'application/zip',
  '.ico': 'image/x-icon',
};
const json = (res, data, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
};
async function body(req, limit = 256 * 1024) {
  let total = 0;
  const chunks = [];
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw fail('请求超过大小上限。', 413);
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!data || Array.isArray(data) || typeof data !== 'object') throw Error();
    return data;
  } catch {
    throw fail('需要 JSON 对象。');
  }
}
async function sendFile(req, res, file, download = false, name = path.basename(file), mime) {
  const info = await stat(file).catch(() => {
    throw fail('文件不存在。', 404);
  });
  if (!info.isFile()) throw fail('文件不存在。', 404);
  const headers = {
    'content-type': mime || types[path.extname(file)] || 'application/octet-stream',
    'accept-ranges': 'bytes',
    'cache-control': 'no-cache',
  };
  if (download) headers['content-disposition'] = "attachment; filename*=UTF-8''" + encodeURIComponent(name);
  let start = 0,
    end = info.size - 1,
    code = 200;
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m || (!m[1] && !m[2])) throw fail('范围无效。', 416);
    start = m[1] ? Number(m[1]) : Math.max(0, info.size - Number(m[2]));
    end = m[1] && m[2] ? Math.min(end, Number(m[2])) : end;
    if (!Number.isSafeInteger(start) || start > end) {
      res.writeHead(416, { 'content-range': 'bytes */' + info.size });
      res.end();
      return;
    }
    headers['content-range'] = 'bytes ' + start + '-' + end + '/' + info.size;
    code = 206;
  }
  res.writeHead(code, { ...headers, 'content-length': Math.max(0, end - start + 1) });
  if (req.method === 'HEAD' || !info.size) return res.end();
  const stream = createReadStream(file, { start, end });
  res.once('close', () => stream.destroy());
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}
function checkRevision(project, revision) {
  if (project.revision !== revision) throw fail('工程版本已变化，请刷新后重试。', 409);
}
function editMany(project, ops) {
  if (!Array.isArray(ops) || ops.length < 1 || ops.length > 40) throw fail('一次编辑需要 1 至 40 个动作。');
  return ops.reduce((p, op) => applyStudioEdit(p, op), project);
}
export async function startStudio({
  dataDir = process.env.MOTIONWEAVE_DATA || path.join(root, '.motionweave'),
  port = Number(process.env.PORT || 4317),
  provider = providerFromEnv(),
  renderer = exportProject,
  assistantPlan,
} = {}) {
  const store = new Store(dataDir);
  await mkdir(store.root, { recursive: true, mode: 0o700 });
  // An OS-managed SQLite lock protects the entire store, even across abrupt exits.
  const lease = new DatabaseSync(path.join(store.root, '.session.sqlite'));
  try {
    lease.exec('BEGIN EXCLUSIVE');
    await store.init();
  } catch (e) {
    lease.close();
    throw Error('无法独占打开工程库，请检查目录或已运行的服务。', { cause: e });
  }
  let exporting = false;
  const openfilmBin = path.join(
    root,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'openfilm.cmd' : 'openfilm'
  );
  const benches = new Workbenches({ store, renderer, openfilmBin });
  const generation = new GenerationBridge({ benches, store });
  const assistantRuns = new AssistantRuns({
    store,
    provider,
    plan: assistantPlan,
    render: async (project, format, directory, signal, resolveAsset) => {
      if (exporting) throw fail('另一项导出正在运行。', 429);
      exporting = true;
      try {
        return await renderer({
          project,
          format,
          directory,
          signal,
          assetPath: resolveAsset || ((a) => store.assetPath(project, a)),
          openfilmBin,
        });
      } finally {
        exporting = false;
      }
    },
  });
  let assistantStatus = null;
  const getCliStatus = () => {
    if (!assistantStatus || Date.now() >= assistantStatus.until)
      assistantStatus = { until: Date.now() + 20000, value: cliStatus().catch(() => []) };
    return assistantStatus.value;
  };
  const server = http.createServer(async (req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('cross-origin-resource-policy', 'same-origin');
    res.setHeader(
      'content-security-policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'; frame-src http://127.0.0.1:* http://localhost:*; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
    );
    try {
      const host = req.headers.host,
        ownPort = server.address().port;
      if (!['127.0.0.1:' + ownPort, 'localhost:' + ownPort].includes(host))
        throw fail('仅允许本机工作台访问。', 403);
      if (req.headers.origin && req.headers.origin !== 'http://' + host) throw fail('请求来源无效。', 403);
      const u = new URL(req.url, 'http://' + host);
      const method = req.method;
      if (!['GET', 'HEAD', 'POST'].includes(method)) throw fail('不支持此操作。', 405);
      if (method === 'POST' && req.headers['x-motionweave'] !== 'studio')
        throw fail('缺少工作台请求标识。', 403);
      if (!u.pathname.startsWith('/api/')) {
        if (method === 'POST') throw fail('地址无效。', 404);
        const key = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
        if (!/^[a-zA-Z0-9_-]+\.(?:css|html|js|svg|ico)$/.test(key)) throw fail('地址无效。', 404);
        return await sendFile(req, res, path.join(root, 'web', key));
      }
      const parts = u.pathname.slice(5).split('/');
      const [resource, id, action, detail, ...tail] = parts;
      const get = method === 'GET',
        post = method === 'POST';
      if (resource === 'status' && get && parts.length === 1)
        return json(res, {
          mode: provider ? 'model' : 'local',
          assistants: [
            { id: 'local', label: '本机工具', available: true, detail: '离线编辑、取帧、转写和导出' },
            ...(await getCliStatus()),
            {
              id: 'model',
              label: provider?.model || '自定义模型',
              available: Boolean(provider),
              detail: provider ? '已配置模型服务' : '尚未配置模型服务',
            },
          ],
          attachmentTypes: Object.keys(attachmentTypes),
          attachmentLimit: Math.max(...Object.values(attachmentTypes).map((t) => t.bytes)),
          attachmentByteLimits: Object.fromEntries(
            Object.entries(attachmentTypes).map(([ext, t]) => [ext, t.bytes])
          ),
          model: provider?.model || null,
          editroomAvailable: await canOpenEditroom(),
          hyperframesAvailable: await executable(
            process.env.MOTIONWEAVE_HYPERFRAMES_BIN || path.join(root, 'node_modules', '.bin', 'hyperframes')
          ),
          nativeRenderAvailable:
            process.platform === 'darwin' &&
            (await executable(
              process.env.MOTIONWEAVE_EDITROOM_RENDER_BIN ||
                path.join(root, '.motionweave-tools', 'EditroomRender')
            )),
        });
      if (resource === 'template-catalog' && get && parts.length === 1)
        return json(
          res,
          await listTemplates({
            query: u.searchParams.get('q') || '',
            category: u.searchParams.get('category') || undefined,
            offset: Number(u.searchParams.get('offset') || 0),
            limit: Number(u.searchParams.get('limit') || 24),
          })
        );
      if (resource === 'import' && post && parts.length === 1)
        return json(res, await restoreArchive(req, store), 201);
      if (resource === 'skills' && get && parts.length === 1) return json(res, { skills: skillCatalog() });
      if (resource !== 'projects') throw fail('地址无效。', 404);
      if (parts.length === 1) {
        if (get) return json(res, { projects: await store.list() });
        if (post) return json(res, await store.create((await body(req)).name), 201);
      }
      const { project } = await store.read(id);
      if (get && parts.length === 2) return json(res, project);
      if (
        (get || method === 'HEAD') &&
        action === 'analysis' &&
        validId(detail) &&
        tail.length === 1 &&
        /^(?:image|waveform|histogram|vectorscope)\.png$/.test(tail[0])
      ) {
        return await sendFile(req, res, path.join(store.dir(id), 'analysis', detail, tail[0]));
      }
      if (action === 'workbenches') {
        if (get && !detail) return json(res, await benches.list(id));
        if (post && !detail) return json(res, await benches.create(project, await body(req)), 201);
        if (
          validId(detail) &&
          tail.length === 1 &&
          ['sources', 'source', 'restore-source', 'source-suggest'].includes(tail[0])
        ) {
          const { sourceList, sourceRead, sourceWrite, sourceRestore } = await import(
            './workspace/source-edits.mjs'
          );
          const { meta, sourceDirectory } = await benches.info(id, detail);
          if (meta.engine === 'editroom')
            throw fail('此面板编辑 HTML 动效源码，请在 Editroom 中编辑 .room。');
          const opts = {
            rootDirectory: sourceDirectory,
            historyDirectory: path.join(store.dir(id), 'source-history', detail),
          };
          if (post && tail[0] === 'source-suggest') {
            const b = await body(req),
              controller = new AbortController(),
              abort = () => {
                if (!res.writableEnded) controller.abort();
              };
            res.once('close', abort);
            const { suggestSource } = await import('./workspace/source-assistant.mjs');
            try {
              return json(
                res,
                await suggestSource({
                  ...opts,
                  path: b.path,
                  message: b.message,
                  expectedHash: b.expectedHash,
                  assistant: b.assistant,
                  provider,
                  signal: controller.signal,
                })
              );
            } finally {
              res.off('close', abort);
            }
          }
          if (get && tail[0] === 'sources') return json(res, await sourceList(opts));
          if (get && tail[0] === 'source')
            return json(res, await sourceRead({ ...opts, path: u.searchParams.get('path') }));
          if (post && tail[0] === 'source') {
            const b = await body(req, 6 * 1024 * 1024);
            return json(
              res,
              await sourceWrite({ ...opts, path: b.path, text: b.text, expectedHash: b.expectedHash })
            );
          }
          if (post && tail[0] === 'restore-source') {
            const b = await body(req);
            return json(res, await sourceRestore({ ...opts, path: b.path, expectedHash: b.expectedHash }));
          }
        }
        if (validId(detail)) {
          if (post && tail.length === 1 && tail[0] === 'models')
            return json(res, await generation.models(id, detail));
          if (post && tail.length === 1 && tail[0] === 'generate')
            return json(res, await generation.submit(id, detail, await body(req)), 202);
          if (get && tail.length === 1 && tail[0] === 'jobs')
            return json(res, await generation.jobs(id, detail));
          if (post && tail.length === 3 && tail[0] === 'jobs') {
            if (tail[2] === 'cancel') return json(res, await generation.cancel(id, detail, tail[1]));
            if (tail[2] === 'import') {
              const b = await body(req);
              return json(res, await generation.importResult(project, detail, tail[1], b.revision));
            }
          }
        }
        if (post && validId(detail) && tail.length === 1) {
          if (tail[0] === 'open') {
            const opened = await benches.open(id, detail);
            return json(
              res,
              opened.url ? { ...opened, ...(await embeddingPolicy(opened.url, 'http://' + host)) } : opened
            );
          }
          if (tail[0] === 'render-return') {
            if (exporting) throw fail('另一个导出正在执行。', 429);
            const b = await body(req);
            exporting = true;
            const controller = new AbortController();
            const aborted = () => {
              if (!res.writableEnded) controller.abort();
            };
            res.once('close', aborted);
            try {
              return json(res, await benches.renderReturn(project, detail, b.revision, controller.signal));
            } finally {
              exporting = false;
              res.off('close', aborted);
            }
          }
          if (tail[0] === 'trust') return json(res, await benches.trust(id, detail));
          if (tail[0] === 'archive') return json(res, await benches.archive(id, detail));
          if (tail[0] === 'import') return json(res, await benches.importRoom(id, detail), 201);
          if (tail[0] === 'return' && u.searchParams.has('revision'))
            return json(
              res,
              await benches.returned(
                req,
                project,
                detail,
                Number(u.searchParams.get('revision')),
                u.searchParams.get('name')
              ),
              201
            );
        }
        throw fail('工作区或操作不存在。', 404);
      }
      if (action === 'assistant' && detail === 'runs') {
        if (post && !tail.length) return json(res, assistantRuns.start(project, await body(req)), 202);
        if (get && !tail.length) return json(res, { runs: assistantRuns.list(id) });
        if (get && tail.length === 1) return json(res, await assistantRuns.view(id, tail[0]));
        if (post && tail.length === 2 && tail[1] === 'cancel')
          return json(res, assistantRuns.cancel(id, tail[0]));
        throw fail('未知任务。', 404);
      }
      if ((get || method === 'HEAD') && action === 'assistant' && detail === 'files' && tail.length === 2) {
        const [jobId, filename] = tail;
        if (
          !validId(jobId) ||
          !/^[a-z0-9-]+\.(jpg|srt|mp4|wav)$/.test(filename) ||
          !project.messages.some((m) => m.runId === jobId && m.outputs?.some((o) => o.url === u.pathname))
        )
          throw fail('找不到本工程的输出。', 404);
        return await sendFile(
          req,
          res,
          path.join(store.dir(id), 'assistant-output', jobId, filename),
          u.searchParams.has('download') || filename.endsWith('.srt')
        );
      }
      if (action === 'attachments') {
        if (post && !detail) {
          if (!u.searchParams.has('revision')) throw fail('缺少工程版本。');
          const revision = Number(u.searchParams.get('revision'));
          checkRevision(project, revision);
          const item = await uploadAttachment({ req, store, project, name: u.searchParams.get('name') });
          try {
            return json(
              res,
              await store.mutate(id, revision, (s) => ({
                ...s.project,
                attachments: [...(s.project.attachments || []), item],
              })),
              201
            );
          } catch (e) {
            await destroyAttachment({ store, project, id: item.id });
            throw e;
          }
        }
        if ((get || method === 'HEAD') && tail.length === 1 && ['preview', 'file'].includes(tail[0])) {
          const f = await openAttachment({ store, project, id: detail, preview: tail[0] === 'preview' });
          return await sendFile(req, res, f.file, tail[0] === 'file', f.name, f.mime);
        }
        if (post && tail.length === 1 && tail[0] === 'remove') {
          const b = await body(req);
          if (assistantRuns.list(id).some((j) => ['queued', 'running'].includes(j.status)))
            throw fail('请等待本工程的对话结束或先停止任务。', 409);
          const next = await store.mutate(id, b.revision, (s) => {
            const refs = s.project.attachments || [];
            if (!refs.some((a) => a.id === detail)) throw fail('附件不属于当前项目。', 404);
            return { ...s.project, attachments: refs.filter((a) => a.id !== detail) };
          });
          await destroyAttachment({ store, project, id: detail });
          return json(res, next);
        }
        if (post && tail.length === 1 && tail[0] === 'materialize') {
          const b = await body(req);
          return json(
            res,
            await store.mutate(id, b.revision, (s) => bindReference(store, s.project, detail))
          );
        }
        throw fail('未知附件操作。', 404);
      }
      if (get && action === 'skills' && parts.length === 3)
        return json(res, { skills: skillCatalog(project) });
      if ((get || method === 'HEAD') && action === 'media' && parts.length === 4) {
        const asset = project.assets.find((a) => path.basename(a.url) === detail);
        if (!asset) throw fail('素材不存在。', 404);
        return await sendFile(req, res, store.assetPath(project, asset));
      }
      if (
        (get || method === 'HEAD') &&
        action === 'exports' &&
        parts.length === 5 &&
        validId(detail) &&
        /^[a-zA-Z0-9_.-]+\.(zip|mp4)$/.test(tail[0])
      ) {
        return await sendFile(req, res, path.join(store.dir(id), 'exports', detail, tail[0]), true);
      }
      const replace = action === 'media' && parts.length === 5 && tail[0] === 'replace' && validId(detail);
      if (
        !post ||
        !(
          parts.length === 3 ||
          replace ||
          (parts.length === 4 && action === 'skills' && ['import', 'import-markdown'].includes(detail))
        )
      )
        throw fail('地址无效。', 404);
      if (action === 'assets' || replace) {
        const revision = Number(u.searchParams.get('revision'));
        if (!u.searchParams.has('revision')) throw fail('缺少工程版本。');
        checkRevision(project, revision);
        const previous = replace ? project.assets.find((a) => a.id === detail) : null;
        if (replace && !previous) throw fail('素材不在当前工程。', 404);
        if (!replace && project.assets.length >= 128) throw fail('每个工程上限 128 份素材。');
        const asset = await receiveAsset(req, store, project, u.searchParams.get('name'));
        let file = path.join(store.dir(id), 'media', path.basename(asset.url));
        try {
          const sourceFormat = u.searchParams.get('sourceFormat'),
            entry = u.searchParams.get('sourceEntry');
          if (sourceFormat) {
            if (
              !['openmotion', 'openfilm', 'editroom'].includes(sourceFormat) ||
              !entry ||
              /[\/\\\x00-\x1f]/u.test(entry) ||
              entry.length > 150
            )
              throw fail('外部来源无效。');
            asset.sourceFormat = sourceFormat;
            asset.sourceEntry = entry;
          }
          if (previous) {
            if (previous.kind !== asset.kind) throw fail('替换素材必须与原素材类型相同。');
            const name = previous.id + '-' + asset.id + path.extname(file),
              dest = path.join(path.dirname(file), name);
            await rename(file, dest);
            file = dest;
            asset.id = previous.id;
            asset.url = '/api/projects/' + id + '/media/' + name;
          }
          const updated = await store.mutate(id, revision, (s) => {
            if (previous) assertAssetReplacement(s, asset);
            return {
              ...s.project,
              assets: previous
                ? s.project.assets.map((a) => (a.id === asset.id ? asset : a))
                : [...s.project.assets, asset],
            };
          });
          return json(res, updated, replace ? 200 : 201);
        } catch (e) {
          await rm(file, { force: true });
          throw e;
        }
      }
      const b = await body(req, action === 'process-media' ? 512 * 1024 : undefined);
      checkRevision(project, b.revision);
      if (action === 'analyze-media') {
        const controller = new AbortController(),
          abort = () => {
            if (!res.writableEnded) controller.abort();
          };
        res.once('close', abort);
        try {
          return json(
            res,
            await inspectMedia({
              store,
              project,
              clipId: b.clipId,
              at: b.at,
              kind: b.kind,
              signal: controller.signal,
            })
          );
        } finally {
          res.off('close', abort);
        }
      }
      if (action === 'process-media') {
        if (exporting) throw fail('另一个媒体任务正在运行。', 429);
        const { processMedia } = await import('./workspace/media-lab.mjs');
        const controller = new AbortController(),
          abort = () => {
            if (!res.writableEnded) controller.abort();
          };
        res.once('close', abort);
        exporting = true;
        try {
          return json(
            res,
            await processMedia({
              store,
              project,
              clipId: b.clipId,
              operation: b.operation,
              parameters: b.parameters || {},
              signal: controller.signal,
            })
          );
        } finally {
          exporting = false;
          res.off('close', abort);
        }
      }
      if (action === 'export' || action === 'open-editroom') {
        const open = action === 'open-editroom';
        if (open && !(await canOpenEditroom())) throw fail('本机未安装 Editroom 简体中文版。', 400);
        if (exporting) throw fail('另一项导出正在运行。', 429);
        exporting = true;
        const exportId = randomUUID(),
          dir = path.join(store.dir(id), 'exports', exportId);
        try {
          await mkdir(dir, { recursive: true, mode: 0o700 });
          if (b.format === 'motionweave' && b.rangeOnly)
            throw fail('完整工程包保留整条时间轴，请取消仅导出选区。');
          const result =
            b.format === 'motionweave' && !open
              ? await bundleProject({ store, project, directory: dir, benches })
              : await renderer({
                  project: b.rangeOnly === true ? rangeProject(project) : project,
                  format: open ? 'editroom' : b.format,
                  directory: dir,
                  assetPath: (a) => store.assetPath(project, a),
                  openfilmBin: path.join(
                    root,
                    'node_modules',
                    '.bin',
                    process.platform === 'win32' ? 'openfilm.cmd' : 'openfilm'
                  ),
                });
          if (path.dirname(result.file) !== dir || path.basename(result.file) !== result.filename)
            throw Error('导出位置无效。');
          if (open) {
            const native = await mkdtemp(path.join(dir, 'native-'));
            await run('/usr/bin/ditto', ['-x', '-k', result.file, native]);
            await run('/usr/bin/open', ['-a', appPath, path.join(native, 'Timeline.room')]);
          }
          return json(res, {
            url: '/api/projects/' + id + '/exports/' + exportId + '/' + encodeURIComponent(result.filename),
            filename: result.filename,
          });
        } catch (e) {
          await rm(dir, { recursive: true, force: true });
          throw e;
        } finally {
          exporting = false;
        }
      }
      if(action==='template-board'){
        const {importTemplateBoard}=await import('./workspace/template-board.mjs');
        const {project:proposed}=await importTemplateBoard(project,b.templateId);
        return json(res,await store.mutate(id,b.revision,s=>{recordUndo(s);return proposed;}));
      }
      const plan =
        action === 'chat' ? await planChat(project, b.message, b.clipId, provider, b.playheadFrame) : null;
      const updated = await store.mutate(
        id,
        b.revision,
        (s) => {
          const p = s.project;
          if (action === 'chat') {
            const ops = plan.ops || [];
            if (ops.length) recordUndo(s);
            const after = ops.length ? editMany(p, ops) : p;
            return {
              ...after,
              messages: [
                ...after.messages,
                { role: 'user', content: b.message },
                { role: 'assistant', content: plan.reply },
              ].slice(-200),
            };
          }
          if (action === 'analysis-markers') {
            recordUndo(s);
            return markAnalysis(p, b.points);
          }
          if (action === 'board') {
            recordUndo(s);
            return editBoard(p, b.op);
          }
          if (action === 'markers') {
            recordUndo(s);
            return editMarkers(p, b);
          }
          if (action === 'range') {
            recordUndo(s);
            return changeRange(p, b);
          }
          if (action === 'settings') {
            recordUndo(s);
            return changeSettings(p, b);
          }
          if (action === 'captions') {
            recordUndo(s);
            return authorCues(p, b.sourceClipId, b.timeSheet);
          }
          if (action === 'edit') {
            recordUndo(s);
            return editMany(p, b.ops ?? [b.op]);
          }
          if (action === 'skills') {
            if (detail === 'import-markdown') return importInstruction(p, b.markdown);
            return detail === 'import' ? installSkill(p, b.definition) : setSkills(p, b.ids);
          }
          if (action === 'undo' || action === 'redo') {
            const from = s[action],
              to = s[action === 'undo' ? 'redo' : 'undo'];
            if (!from.length) throw fail(action === 'undo' ? '没有可撤销的编辑。' : '没有可重做的编辑。');
            to.push(timelineSnapshot(p));
            return restoreTimeline(p, from.pop());
          }
          throw fail('未知操作。', 404);
        },
        { history: action === 'undo' || action === 'redo' }
      );
      json(res, updated);
    } catch (e) {
      if (res.headersSent || res.destroyed) return;
      const status = e.status || (e.code && /^(EACCES|EIO|ENOSPC|EROFS)$/.test(e.code) ? 500 : 400);
      json(res, { error: status === 500 ? '本地存储异常，请检查磁盘。' : e.message || '请求失败。' }, status);
    }
  });
  server.requestTimeout = 30 * 60 * 1000;
  server.on('close', () => {
    benches.stop();
    const draining = assistantRuns.stop();
    if (draining) draining.finally(() => lease.close());
    else lease.close();
  });
  await new Promise((ok, no) => {
    server.once('error', no);
    server.listen(port, '127.0.0.1', ok);
  }).catch((e) => {
    lease.close();
    throw e;
  });
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const server = await startStudio();
  console.log('MotionWeave Studio  http://127.0.0.1:' + server.address().port);
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => server.close());
}
