import { constants } from 'node:fs';
import { open, lstat, realpath, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import path from 'node:path';
import { receiveAsset } from '../media.mjs';
import { fail, validId } from '../store.mjs';

const localProject = 'project';
const kinds = new Set(['image', 'video', 'audio']);
const modes = new Set(['text-to-image', 'text-to-video', 'text-to-audio', 'text-to-speech']);
const states = new Set(['queued', 'running', 'failed', 'completed', 'cancelled']);
const mediaLimit = 512 * 1024 * 1024;
function reject(message, status = 400) {
  throw fail(message, status);
}
const small = (v, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');
function assertOwnKeys(obj, keys) {
  if (
    !obj ||
    Array.isArray(obj) ||
    typeof obj !== 'object' ||
    Object.keys(obj).some((k) => !keys.includes(k))
  )
    reject('生成请求包含未知字段。');
}
async function payload(origin, endpoint, method = 'GET', body) {
  const url = new URL('/motion-api/' + endpoint, origin);
  const res = await fetch(url, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
    headers: { origin, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }).catch(() => reject('OpenMotion 本机生成服务没有响应。', 502));
  if (!res.ok) {
    await res.body?.cancel();
    const status = res.status;
    if (status === 404) reject('本工作区的原生资源不存在。', 404);
    if (status === 401 || status === 403)
      reject('原生 Studio 拒绝了当前请求，请检查隔离工作区中的配置。', 403);
    reject(
      'OpenMotion 生成服务拒绝请求（HTTP ' + status + '），请查看当前原生 Studio 的模型设置或任务详情。',
      status >= 500 ? 502 : 400
    );
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    if ((size += chunk.length) > 4 * 1024 * 1024) reject('本机生成服务返回数据过大。', 502);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    reject('OpenMotion 未返回有效的生成服务数据。', 502);
  }
}
function publicModel(model, available) {
  const mode = small(model.mode);
  const fields = (model.generationOptions?.fields || [])
    .slice(0, 60)
    .filter((f) => /^[\w.-]{1,64}$/.test(f.key) && ['boolean', 'number', 'choice', 'text'].includes(f.kind))
    .map((f) => {
      const row = { key: f.key, label: small(f.label), kind: f.kind };
      for (const k of ['min', 'max', 'step', 'default', 'required'])
        if (['number', 'boolean', 'string'].includes(typeof f[k])) row[k] = f[k];
      if (Array.isArray(f.choices))
        row.choices = f.choices
          .slice(0, 200)
          .filter((c) => ['string', 'number', 'boolean'].includes(typeof c.value))
          .map((c) => ({ value: c.value, label: small(c.label) }));
      return row;
    });
  return {
    id: small(model.id, 300),
    label: small(model.label),
    provider: small(model.provider),
    modality: model.modality,
    mode,
    modes: modes.has(mode) ? [mode] : [],
    available: available.has(model.provider) && modes.has(mode),
    description: small(model.description, 600),
    ...(fields.length
      ? {
          generationOptions: {
            delivery: model.generationOptions.delivery === 'prompt' ? 'prompt' : 'provider',
            fields,
          },
        }
      : {}),
  };
}
function controls(input, model) {
  const fields = model.generationOptions?.fields || [];
  const options = input ?? {};
  assertOwnKeys(
    options,
    fields.map((f) => f.key)
  );
  const result = {};
  for (const field of fields) {
    if (
      /key|credential|token|endpoint|webhook|url|path|authorization|^(?:constructor|prototype|__proto__)$/i.test(
        field.key
      ) &&
      Object.hasOwn(options, field.key)
    )
      reject('不能通过生成参数设置地址、凭证或文件。');
    const value = options[field.key];
    if (value === undefined) {
      if (field.required && field.default === undefined) reject('请填写模型参数：' + field.label);
      continue;
    }
    const ok =
      field.kind === 'choice'
        ? field.choices?.some((c) => c.value === value)
        : field.kind === 'boolean'
        ? typeof value === 'boolean'
        : field.kind === 'number'
        ? Number.isFinite(value) &&
          (!Number.isFinite(field.min) || value >= field.min) &&
          (!Number.isFinite(field.max) || value <= field.max) &&
          (field.step !== 1 || Number.isInteger(value))
        : typeof value === 'string' && value.length <= 2048;
    if (!ok) reject('生成参数无效：' + field.label);
    result[field.key] = value;
  }
  return result;
}
function owned(job, id) {
  if (
    !job ||
    !validId(job.id) ||
    (id && job.id !== id) ||
    job.projectId !== localProject ||
    job.library ||
    !states.has(job.state) ||
    !kinds.has(job.modality)
  )
    reject('找不到归属于本工程的生成任务。', 404);
  return job;
}
function desc(job) {
  const outputs = (Array.isArray(job.assets) ? job.assets : []).map((a) => ({
    name: path.posix.basename(String(a.path)),
    mime: small(a.mimeType),
    bytes: a.bytes,
    available: a.available !== false,
  }));
  return {
    id: job.id,
    state: job.state,
    modality: job.modality,
    model: small(job.model?.id, 300),
    mode: small(job.model?.mode),
    prompt: small(job.prompt, 20000),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    phase: small(job.phase),
    canCancel: job.state === 'queued' || job.state === 'running',
    canImport: job.state === 'completed' && outputs.length > 0 && outputs.every((a) => a.available),
    ...(job.state === 'failed' ? { error: '原生生成任务失败，请在此次 OpenMotion 工作区查看详情。' } : {}),
    outputs,
  };
}
async function handleWithin(root, rel, cap) {
  const base = await realpath(root);
  if (
    !rel ||
    path.isAbsolute(rel) ||
    /[\\:\x00-\x1f]/.test(rel) ||
    rel.split('/').some((s) => !s || s === '..' || s === '.')
  )
    reject('原生输出地址无效。');
  let next = base;
  for (const component of rel.split('/')) {
    next = path.join(next, component);
    if ((await lstat(next)).isSymbolicLink()) reject('拒绝跟随原生输出中的符号链接。');
  }
  const h = await open(next, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const s = await h.stat();
    if (!s.isFile() || s.size > cap || s.size <= 0 || (await realpath(next)) !== next)
      reject('原生输出文件无效。');
    return h;
  } catch (e) {
    await h.close();
    throw e;
  }
}
async function versionOf(source, job, index) {
  const target = job.libraryAssets?.[index];
  if (!target || !validId(target.assetId) || !validId(target.versionId))
    reject('生成任务没有可校验的原生素材版本。', 422);
  // The official gateway removes its temporary outputs.json on success. Its
  // durable workspace library version retains the exact hash and byte count.
  const root = path.dirname(await realpath(source));
  const h = await handleWithin(root, 'asset-library/records/' + target.assetId + '.json', 2 * 1024 * 1024);
  try {
    const rec = JSON.parse(await h.readFile('utf8'));
    const v = rec.versions?.find(
      (row) => row.id === target.versionId && row.jobId === job.id && row.source === 'generated'
    );
    if (rec.id !== target.assetId || rec.modality !== job.modality || !v || !/^[a-f0-9]{64}$/.test(v.sha256))
      reject('生成任务与校验记录不匹配。', 422);
    return v;
  } finally {
    await h.close();
  }
}

export class GenerationBridge {
  constructor({ benches, store }) {
    this.benches = benches;
    this.store = store;
  }
  async connection(id, wid) {
    if (!validId(id) || !validId(wid)) reject('无效工作区编号。', 404);
    const info = await this.benches.info(id, wid);
    if (info.meta.engine !== 'openmotion') reject('媒体生成需要 OpenMotion 原生工作区。');
    const scoped = path.join(await realpath(this.store.dir(id)), 'workbenches', wid, 'workspace', 'project');
    if ((await realpath(info.sourceDirectory)) !== scoped) reject('原生来源目录不属于本工程。', 403);
    const opened = await this.benches.open(id, wid);
    let u;
    try {
      u = new URL(opened.url);
    } catch {
      reject('原生生成服务未就绪。', 503);
    }
    if (
      u.protocol !== 'http:' ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) ||
      !u.port ||
      u.username ||
      u.password
    )
      reject('生成网关必须为当前原生工作区的本机端口。', 502);
    return { origin: u.origin, source: info.sourceDirectory };
  }
  async catalog(origin) {
    const available = (await payload(origin, 'models/capabilities')).providers;
    const providers = new Set((available || []).filter((p) => p.available).map((p) => p.id));
    const models = [];
    let offset = 0;
    do {
      const page = await payload(origin, 'models?limit=100&offset=' + offset);
      if (!Array.isArray(page.models)) reject('原生模型目录无效。', 502);
      models.push(...page.models.filter((m) => kinds.has(m.modality)).map((m) => publicModel(m, providers)));
      if (page.nextOffset === null || page.nextOffset === undefined) break;
      if (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset || page.nextOffset > 10000)
        reject('原生模型目录分页无效。', 502);
      offset = page.nextOffset;
    } while (true);
    return {
      models,
      providers: (available || []).map((p) => ({
        id: small(p.id),
        label: small(p.label),
        available: !!p.available,
      })),
    };
  }
  async models(id, wid) {
    return this.catalog((await this.connection(id, wid)).origin);
  }
  async submit(id, wid, input) {
    assertOwnKeys(input, ['model', 'modality', 'prompt', 'mode', 'requestId', 'parameters']);
    if (
      !validId(input.requestId) ||
      !kinds.has(input.modality) ||
      typeof input.model !== 'string' ||
      input.model.length > 300 ||
      typeof input.prompt !== 'string' ||
      !input.prompt.trim() ||
      input.prompt.length > 20000
    )
      reject('模型、模态、提示词或请求编号无效。');
    const { origin } = await this.connection(id, wid);
    const model = (await this.catalog(origin)).models.find(
      (m) => m.id === input.model && m.modality === input.modality
    );
    if (!model || !model.available)
      reject('当前隔离工作区未配置可用的该模型，请先在原生 Studio 的模型设置中连接提供商。', 409);
    const mode = input.mode || model.mode;
    if (!model.modes.includes(mode)) reject('所选模型不支持此生成模式。');
    const body = {
      projectId: localProject,
      idempotencyKey: 'mw-' + input.requestId,
      model: model.id,
      modality: model.modality,
      mode,
      prompt: input.prompt.trim(),
      parameters: controls(input.parameters, model),
    };
    const result = await payload(origin, 'generations', 'POST', body);
    return { job: desc(owned(result.job)) };
  }
  async jobs(id, wid) {
    const { origin } = await this.connection(id, wid);
    const result = await payload(origin, 'generations?projectId=' + localProject);
    if (!Array.isArray(result.jobs)) reject('生成任务列表无效。', 502);
    return {
      jobs: result.jobs.filter((j) => j.projectId === localProject && !j.library).map((j) => desc(owned(j))),
    };
  }
  async cancel(id, wid, jobId) {
    if (!validId(jobId)) reject('生成任务编号无效。');
    const { origin } = await this.connection(id, wid);
    const job = owned((await payload(origin, 'generations/' + jobId)).job, jobId);
    if (!['queued', 'running'].includes(job.state)) return { job: desc(job) };
    return {
      job: desc(owned((await payload(origin, 'generations/' + jobId + '/cancel', 'POST', {})).job, jobId)),
    };
  }
  async importResult(project, wid, jobId, revision) {
    if (!validId(jobId)) reject('生成任务编号无效。');
    const { origin, source } = await this.connection(project.id, wid);
    const job = owned((await payload(origin, 'generations/' + jobId)).job, jobId);
    if (!desc(job).canImport || job.assets.length > 16)
      reject('仅能导入本工作区已完成且可用的原生成果。', 409);
    const latest = (await this.store.read(project.id)).project;
    const imported = (p, i) =>
      p.assets.find(
        (a) => a.generation?.workbenchId === wid && a.generation.jobId === jobId && a.generation.index === i
      );
    if (job.assets.every((_, i) => imported(latest, i))) return latest;
    const created = [];
    try {
      return await this.store.mutate(project.id, revision, async (s) => {
        const p = s.project,
          assets = [...p.assets];
        if (assets.length + job.assets.filter((_, i) => !imported(p, i)).length > 128)
          reject('素材库容量不足。');
        let sum = 0;
        for (const [index, raw] of job.assets.entries()) {
          if (imported(p, index)) continue;
          const pattern = new RegExp(
            '^assets/generated/' +
              job.id +
              '-' +
              (index + 1) +
              '\\.(png|jpg|jpeg|webp|mp4|mov|webm|wav|mp3|m4a|ogg|flac)$'
          );
          if (
            !pattern.test(raw.path) ||
            !Number.isSafeInteger(raw.bytes) ||
            raw.bytes <= 0 ||
            (sum += raw.bytes) > mediaLimit
          )
            reject('原生生成文件路径或大小无效。', 422);
          const v = await versionOf(source, job, index);
          if (v.bytes !== raw.bytes || v.mimeType !== raw.mimeType)
            reject('原生素材版本的大小或格式不匹配。', 422);
          const h = await handleWithin(source, raw.path, mediaLimit);
          try {
            if ((await h.stat()).size !== raw.bytes) reject('生成文件大小已变化。', 422);
            const digest = createHash('sha256');
            const stream = h.createReadStream({ autoClose: false });
            const verify = new Transform({
              transform(chunk, encoding, next) {
                digest.update(chunk);
                next(null, chunk);
              },
            });
            verify.headers = { 'content-length': String(raw.bytes) };
            stream.on('error', (e) => verify.destroy(e));
            stream.pipe(verify);
            let asset;
            try {
              asset = await receiveAsset(verify, this.store, p, path.basename(raw.path));
            } finally {
              stream.destroy();
              verify.destroy();
            }
            created.push(path.join(this.store.dir(p.id), 'media', path.basename(asset.url)));
            if (asset.kind !== job.modality || digest.digest('hex') !== v.sha256)
              reject('生成素材内容或 SHA-256 校验不一致。', 422);
            assets.push({
              ...asset,
              generation: {
                workbenchId: wid,
                jobId,
                index,
                sha256: v.sha256,
                model: small(job.model?.id, 300),
              },
            });
          } finally {
            await h.close();
          }
        }
        return { ...p, assets };
      });
    } catch (e) {
      await Promise.all(created.map((f) => rm(f, { force: true })));
      if (e.status) throw e;
      reject('未能核验本机生成结果，请检查原生素材和记录是否仍在。', 422);
    }
  }
}
