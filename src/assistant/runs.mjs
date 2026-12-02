import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, copyFile } from 'node:fs/promises';
import { applyStudioEdit as applyEdit } from '../workspace/operations.mjs';
import { localChat } from '../domain/index.mjs';
import { authorCues } from '../domain/captions.mjs';
import { fail, recordUndo, validId } from '../store.mjs';
import {
  prepareReferences,
  prepareAssetReferences,
  openAttachment,
  materializeAttachment,
  attachmentLimit,
} from './attachments.mjs';
import { synthesize } from './speech.mjs';
import { agentPlan } from './planner.mjs';
import { extractFrame, transcribe, subtitleOps, localToolPlan } from './tools.mjs';

const running = new Set(['queued', 'running']);
const kinds = new Set(['local', 'model', 'codex', 'claude']);
const media = new Set(['image', 'video', 'audio']);
const labels = {
  split: '分割片段',
  duplicate: '复制片段',
  rippleDelete: '波纹删除',
  closeGap: '清除间隙',
  mediaStyle: '调整媒体属性',
  move: '移动片段',
  trim: '裁剪片段',
  addAsset: '添加媒体',
  addTitle: '添加标题',
  addMotion: '添加动效',
  setText: '改字',
  remove: '移除片段',
  style: '调整样式',
  runSkill: '应用项目技能',
};
const isObservation = (op) => ['readFrame', 'transcribe'].includes(op?.type);
function ids(value, allowed) {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > attachmentLimit ||
    value.some((id) => !validId(id) || !allowed.includes(id)) ||
    new Set(value).size !== value.length
  )
    throw fail('引用内容无效或不属于当前工程。');
  return value;
}
function requestFor(p, b) {
  if (!kinds.has(b.assistant)) throw fail('请选择一个可用的助手。');
  if (typeof b.message !== 'string' || b.message.trim().length < 1 || b.message.length > 4000)
    throw fail('消息长度须为 1 至 4000 个字符。');
  if (b.clipId && !p.clips.some((c) => c.id === b.clipId)) throw fail('所选片段不属于当前工程。');
  if (b.playheadFrame != null && (!Number.isSafeInteger(b.playheadFrame) || b.playheadFrame < 0))
    throw fail('播放头位置无效。');
  const attachmentIds = ids(
      b.attachmentIds,
      (p.attachments || []).map((a) => a.id)
    ),
    assetIds = ids(
      b.assetIds,
      p.assets.map((a) => a.id)
    );
  if (attachmentIds.length + assetIds.length > attachmentLimit) throw fail('每条消息最多引用 8 份文件。');
  return {
    message: b.message.trim(),
    attachmentIds,
    assetIds,
    clipId: b.clipId || null,
    assistant: b.assistant,
    revision: p.revision,
    playheadFrame: b.playheadFrame,
  };
}
export async function bindReference(store, project, id) {
  const already = project.assets.some((a) => a.id === id);
  if (!already && project.assets.length >= 128) throw fail('素材库已满。');
  const { asset } = await materializeAttachment({ store, project, id });
  return {
    ...project,
    assets: already ? project.assets : [...project.assets, asset],
    attachments: project.attachments.map((a) => (a.id === id ? { ...a, assetId: asset.id } : a)),
  };
}
function runView(job) {
  const { id, status, events, error, startedAt, finishedAt } = job;
  return { id, status, events, error, startedAt, finishedAt };
}
export class AssistantRuns {
  constructor({ store, provider, render, plan = agentPlan }) {
    this.store = store;
    this.provider = provider;
    this.render = render;
    this.plan = plan;
    this.jobs = new Map();
  }
  list(projectId) {
    return [...this.jobs.values()]
      .filter((j) => j.projectId === projectId)
      .reverse()
      .map(runView);
  }
  get(projectId, id) {
    const j = this.jobs.get(id);
    if (!j || j.projectId !== projectId) throw fail('找不到此工程的任务。', 404);
    return j;
  }
  async view(projectId, id) {
    if (!this.jobs.has(id)) {
      const { project } = await this.store.read(projectId);
      const m = project.messages.find((m) => m.role === 'assistant' && m.runId === id);
      if (m) return { id, status: 'done', events: m.receipt || [], project };
    }
    const job = this.get(projectId, id);
    return {
      ...runView(job),
      ...(job.status === 'done' ? { project: (await this.store.read(projectId)).project } : {}),
    };
  }
  cancel(projectId, id) {
    const job = this.get(projectId, id);
    if (running.has(job.status) && !job.committing) {
      job.controller.abort(new Error('运行已停止。'));
    }
    return runView(job);
  }
  stop() {
    const active = [...this.jobs.values()].filter((j) => running.has(j.status));
    for (const j of active) if (!j.committing) j.controller.abort();
    return active.length ? Promise.all(active.map((j) => j.finished)) : null;
  }
  start(project, b) {
    if (project.revision !== b.revision) throw fail('工程已更新，请刷新后重试。', 409);
    for (const [id, job] of this.jobs)
      if (job.finishedAt && Date.now() - job.finishedAt > 3600000) this.jobs.delete(id);
    const active = [...this.jobs.values()].filter((j) => running.has(j.status));
    if (active.some((j) => j.projectId === project.id)) throw fail('当前工程已有对话任务在处理。', 409);
    if (active.length >= 3) throw fail('本机正在处理三个工程，请稍后重试。', 429);
    const input = requestFor(project, b);
    const job = {
      id: randomUUID(),
      projectId: project.id,
      startedAt: Date.now(),
      status: 'queued',
      events: [],
      controller: new AbortController(),
    };
    let finish;
    job.finished = new Promise((resolve) => {
      finish = resolve;
    });
    this.jobs.set(job.id, job);
    setImmediate(async () => {
      const timeout = setTimeout(() => job.controller.abort(new Error('任务超时。')), 15 * 60 * 1000);
      timeout.unref();
      try {
        job.status = 'running';
        await this.execute(job, project, input);
        job.status = 'done';
      } catch (e) {
        job.status = job.controller.signal.aborted ? 'cancelled' : 'failed';
        job.error = job.controller.signal.aborted
          ? job.controller.signal.reason?.message || '运行已停止。'
          : e.message || '处理失败。';
      } finally {
        clearTimeout(timeout);
        job.finishedAt = Date.now();
        finish();
      }
    });
    return runView(job);
  }
  async execute(job, original, b) {
    const signal = job.controller.signal;
    const event = (text) => {
      if (!signal.aborted && job.events.length < 120)
        job.events.push({ at: Date.now(), text: String(text).slice(0, 220) });
    };
    const dir = path.join(this.store.dir(original.id), 'assistant-output', job.id);
    const urlBase = '/api/projects/' + original.id + '/assistant/files/' + job.id + '/';
    const speechCache = new Map(),
      generatedSources = new Map(),
      processedFiles = new Map(),
      newMediaFiles = [];
    let saved = false;
    const outputs = [],
      actions = [],
      observations = [];
    const addOutput = (name, label, kind, sourceId) =>
      outputs.push({ url: urlBase + name, label, kind, sourceId });
    try {
      signal.throwIfAborted();
      const prior = [...original.messages].reverse().find((m) => m.role === 'user');
      if (
        !b.assetIds.length &&
        !b.attachmentIds.length &&
        prior?.assistant === b.assistant &&
        /(这[个张段份条些]|刚才|上[一轮个张]|继续|它|参考|附件|转写结果|识别结果)/.test(b.message)
      ) {
        b.assetIds = (prior.assetIds || []).filter((id) => original.assets.some((a) => a.id === id));
        b.attachmentIds = (prior.attachmentIds || []).filter((id) =>
          original.attachments?.some((a) => a.id === id)
        );
        if (b.assetIds.length + b.attachmentIds.length) event('沿用本工程上一轮的参考资料');
      }
      const selected = original.clips.find((c) => c.id === b.clipId);
      if (
        !b.assetIds.length &&
        !b.attachmentIds.length &&
        selected?.assetId &&
        (/^\/(?:取帧|转写|探测)/u.test(b.message) ||
          /(?:看看|分析|检查|描述|转写|取帧|提取).{0,10}(?:选中|这段|当前)(?:的)?(?:视频|图片|音频|画面|镜头|素材)/u.test(
            b.message
          ))
      ) {
        b.assetIds = [selected.assetId];
        event('按本条指令读取选中片段的源媒体');
      }
      event('读取本工程的时间轴和所选参考');
      const refs = await prepareReferences({
        store: this.store,
        project: original,
        ids: b.attachmentIds,
        signal,
      });
      const assets = await prepareAssetReferences({
        store: this.store,
        project: original,
        ids: b.assetIds.filter((id) => !b.attachmentIds.includes(id)),
        signal,
      });
      const ref = { items: [...refs.items, ...assets.items], images: [...refs.images, ...assets.images] };
      if (ref.items.length)
        event('已解析 ' + ref.items.length + ' 份参考，准备了 ' + ref.images.length + ' 张画面或预览');
      const source = async (id) => {
        const item = ref.items.find((i) => i.id === id);
        if (!item) throw fail('请明确引用需要处理的文件。');
        if (b.attachmentIds.includes(id))
          return { ...item, ...(await openAttachment({ store: this.store, project: original, id })) };
        return {
          ...item,
          file: this.store.assetPath(
            original,
            original.assets.find((a) => a.id === id)
          ),
        };
      };
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const observe = async (op) => {
        const item = await source(op.sourceId);
        const number = outputs.length + 1;
        if (op.type === 'readFrame') {
          if (item.kind !== 'video') throw fail('请引用视频文件取帧。');
          event('FFmpeg 正在提取「' + item.name + '」第 ' + op.seconds + ' 秒的画面');
          const name = 'frame-' + number + '.jpg',
            file = path.join(dir, name);
          await extractFrame(item.file, op.seconds, file, signal);
          const label = item.name + ' · ' + op.seconds + ' 秒';
          addOutput(name, label, 'image', item.id);
          ref.images.unshift({
            name: label,
            sourceId: item.id,
            mime: 'image/jpeg',
            data: await readFile(file),
          });
          observations.push({ sourceId: item.id, frameSeconds: op.seconds, image: label });
          return '';
        }
        if (!['audio', 'video'].includes(item.kind)) throw fail('请附上音频或带声视频。');
        event('Whisper CLI 正在本机识别「' + item.name + '」');
        const stem = 'speech-' + number,
          text = await transcribe(item.file, dir, stem, signal);
        addOutput(stem + '.srt', item.name + ' · 转写字幕', 'subtitle', item.id);
        observations.push({ sourceId: item.id, transcript: text.slice(0, 16000) });
        return text;
      };
      const invoke = () =>
        this.plan({
          project: original,
          inputs: b,
          reference: ref,
          observations,
          provider: this.provider,
          signal,
          onEvent: event,
        });
      // Slash commands always stay on this host. With a model selected, natural
      // language goes to that model so follow-up questions keep their context.
      const direct =
        b.assistant === 'local' || b.message.startsWith('/') ? localToolPlan(b.message, ref.items) : null;
      let plan = direct;
      if (!plan && b.assistant === 'local') {
        plan = localChat(original, b.message, b.clipId, b.playheadFrame);
        if (!plan.handled && ref.items.length)
          plan = {
            reply:
              '参考已就绪。可以查看附件信息、把媒体放到时间轴、导入 SRT 或提取画面。要结合文稿和画面自由讨论，请选择可用的 Codex CLI 或模型。',
            ops: [],
          };
      }
      if (!plan) {
        event('正在调用 ' + b.assistant + '，根据参考与时间轴整理剪辑方案');
        plan = await invoke();
      }
      let extra = '';
      if (!direct && plan.ops.some(isObservation)) {
        const ops = plan.ops.filter(isObservation);
        if (ops.length > 2) throw fail('一次最多请求两次素材观察。');
        for (const op of ops) await observe(op);
        event('已将本机工具结果交回助手继续处理');
        plan = await invoke();
        if (plan.ops.some(isObservation)) throw fail('助手重复请求读取素材，请缩小参考范围后重试。');
      }
      const transcripts = new Map();
      const sourceVersion = (id) =>
        b.attachmentIds.includes(id)
          ? original.attachments?.find((a) => a.id === id)?.url
          : original.assets.find((a) => a.id === id)?.url;
      const getTranscript = async (sourceId) => {
        const item = await source(sourceId);
        if (!['audio', 'video'].includes(item.kind)) throw fail('请选择语音来源。');
        if (transcripts.has(sourceId)) return transcripts.get(sourceId);
        let location = outputs.find((o) => o.kind === 'subtitle' && o.sourceId === sourceId);
        let from = dir;
        // Media replacements retain asset IDs. Reuse a previous transcript only
        // when the source's immutable media version still matches.
        const currentVersion = sourceVersion(sourceId);
        if (!location)
          for (const m of [...original.messages].reverse()) {
            if (!validId(m.runId)) continue;
            location = m.outputs?.find(
              (o) => o.kind === 'subtitle' && o.sourceId === sourceId && o.sourceVersion === currentVersion
            );
            if (location) {
              from = path.join(this.store.dir(original.id), 'assistant-output', m.runId);
              break;
            }
          }
        const content = location
          ? await readFile(path.join(from, path.basename(location.url)), 'utf8')
          : await observe({ type: 'transcribe', sourceId });
        transcripts.set(sourceId, content);
        return content;
      };
      const compile = async (proposed) => {
        let working = structuredClone(original),
          renderFormat = null;
        const bindings = new Set(),
          edits = [];
        for (const op of proposed.ops) {
          signal.throwIfAborted();
          if (!op || typeof op !== 'object') throw fail('编辑计划中包含无效操作。');
          if (isObservation(op)) continue;
          if (op.type === 'processMedia') {
            const clipId = op.clipId || b.clipId;
            if (!clipId || !working.clips.some((c) => c.id === clipId))
              throw fail('请选择要处理的本工程媒体片段。');
            if (processedFiles.size >= 4) throw fail('单轮可处理最多四段素材。');
            const { processMedia } = await import('../workspace/media-lab.mjs');
            const stage = path.join(dir, 'processing');
            await mkdir(path.join(stage, 'media'), { recursive: true, mode: 0o700 });
            const mediaPath = async (a) =>
              generatedSources.get(a.id) ||
              (bindings.has(a.id)
                ? (await openAttachment({ store: this.store, project: original, id: a.id })).file
                : this.store.assetPath(original, a));
            const paths = new Map();
            for (const a of working.assets) paths.set(a.id, await mediaPath(a));
            const transient = {
              root: stage,
              dir: () => stage,
              assetPath: (_, a) => paths.get(a.id),
              mutate: async (id, rev, apply) => apply({ project: working, undo: [], redo: [] }),
            };
            event('正在本机生成处理副本：' + op.operation);
            const prior = working;
            working = await processMedia({
              store: transient,
              project: working,
              clipId,
              operation: op.operation,
              parameters: op.parameters || {},
              signal,
            });
            for (const asset of working.assets.filter((a) => !prior.assets.some((old) => old.id === a.id))) {
              const file = path.join(stage, 'media', path.basename(asset.url));
              generatedSources.set(asset.id, file);
              processedFiles.set(asset.id, file);
            }
            edits.push({ type: op.type, label: '处理媒体：' + op.operation, clipId });
            continue;
          }
          if (op.type === 'synthesizeSpeech') {
            if (!b.message.match(/配音|朗读|旁白|voice.?over|narrat|speech/i))
              throw fail('请明确提出需要配音的内容。');
            const key = JSON.stringify([op.text, op.voice || null, op.rate || 180]);
            if (!speechCache.has(key)) {
              if (speechCache.size >= 2) throw fail('一轮最多生成两条配音。');
              event('正在调用本地语音合成器');
              const stem = 'narration-' + (speechCache.size + 1);
              const spoken = await synthesize({
                text: op.text,
                voice: op.voice,
                rate: op.rate,
                directory: dir,
                stem,
                signal,
              });
              const id = randomUUID(),
                asset = {
                  id,
                  kind: 'audio',
                  name: '本机旁白-' + (speechCache.size + 1) + '.wav',
                  url: '/api/projects/' + original.id + '/media/' + id + '.wav',
                  durationSeconds: spoken.duration,
                  durationFrames: Math.max(1, Math.round(spoken.duration * working.fps)),
                };
              speechCache.set(key, { asset, file: spoken.file, stem });
            }
            const { asset, file, stem } = speechCache.get(key);
            if (!working.assets.some((a) => a.id === asset.id)) working.assets.push(asset);
            generatedSources.set(asset.id, file);
            working = applyEdit(working, {
              type: 'addAsset',
              assetId: asset.id,
              track: op.track || 'A1',
              ...(op.start !== undefined ? { start: op.start } : {}),
            });
            edits.push({
              type: 'synthesizeSpeech',
              label: '生成配音并添加到音轨',
              clipId: working.clips.at(-1).id,
            });
            continue;
          }
          if (op.type === 'renderVideo') {
            if (renderFormat || !['mp4', 'mp4-native', 'mp4-hyperframes'].includes(op.format))
              throw fail('请选择一个有效的导出引擎。');
            renderFormat = op.format;
            continue;
          }
          if (op.type === 'applySubtitleFile' || op.type === 'applyTranscript') {
            let text,
              isJson = false;
            if (op.type === 'applyTranscript') text = await getTranscript(op.sourceId);
            else {
              const item = await source(op.sourceId);
              if (!/\.(srt|vtt|json)$/i.test(item.name)) throw fail('请引用 SRT、VTT 或逐字时间表 JSON。');
              text = await readFile(item.file, 'utf8');
              isJson = /\.json$/i.test(item.name);
            }
            const anchor = op.clipId || b.clipId || working.clips.find((c) => c.assetId === op.sourceId)?.id;
            if (isJson) working = authorCues(working, anchor, JSON.parse(text));
            else
              for (const cue of subtitleOps(text, working, anchor)) {
                working = applyEdit(working, cue);
                if (anchor) working.clips.at(-1).anchorId = anchor;
              }
            edits.push({ type: op.type, label: '按真实时间码导入字幕' });
            continue;
          }
          if (
            (op.type === 'addAsset' || (op.type === 'boardCard' && op.assetId)) &&
            !working.assets.some((a) => a.id === op.assetId)
          ) {
            const item = (original.attachments || []).find(
              (a) => a.id === op.assetId && b.attachmentIds.includes(a.id)
            );
            if (!item || !media.has(item.kind)) throw fail('所选文件不能加入时间轴。');
            if (working.assets.length >= 128) throw fail('素材库已满。');
            const { file } = await openAttachment({ store: this.store, project: original, id: item.id });
            const filename = item.id + path.extname(file);
            working.assets.push({
              id: item.id,
              name: item.name,
              kind: item.kind,
              url: '/api/projects/' + original.id + '/media/' + filename,
              ...(Number.isFinite(item.duration)
                ? { durationFrames: Math.max(1, Math.round(item.duration * working.fps)) }
                : {}),
            });
            bindings.add(item.id);
          }
          const previous = working;
          working = applyEdit(working, op);
          edits.push({
            type: op.type,
            label: labels[op.type] || '编辑工程',
            clipId:
              op.clipId || working.clips.find((c) => !previous.clips.some((old) => old.id === c.id))?.id,
          });
        }
        return { working, renderFormat, bindings, edits };
      };
      if (direct) for (const op of plan.ops.filter(isObservation)) extra = await observe(op);
      let prepared;
      try {
        prepared = await compile(plan);
      } catch (e) {
        if (direct || b.assistant === 'local' || signal.aborted) throw e;
        event('工程校验发现参数问题，正在让助手修正计划');
        observations.push({
          validationError: e.message,
          rejectedOps: plan.ops,
          instruction: '请纠正不合法的参数，返回完整合法计划。',
        });
        plan = await invoke();
        if (plan.ops.some(isObservation)) throw fail('修复计划中不能新增观察调用。');
        prepared = await compile(plan);
      }
      const { working, renderFormat, bindings, edits } = prepared;
      actions.push(...edits);
      const changed = edits.length > 0;
      for (const o of outputs) if (o.sourceId) o.sourceVersion = sourceVersion(o.sourceId);
      if (renderFormat) {
        event('正在调用 ' + renderFormat + ' 渲染器导出当前剪辑');
        const r = await this.render(working, renderFormat, dir, signal, async (asset) =>
          generatedSources.has(asset.id)
            ? generatedSources.get(asset.id)
            : bindings.has(asset.id)
            ? (
                await openAttachment({ store: this.store, project: original, id: asset.id })
              ).file
            : this.store.assetPath(original, asset)
        );
        addOutput(r.filename, '下载成片 · ' + renderFormat, 'video');
      }
      signal.throwIfAborted();
      if (changed) event('已验证编辑动作，正在保存同一条时间轴');
      await this.store.mutate(original.id, b.revision, async (s) => {
        signal.throwIfAborted();
        job.committing = true;
        if (changed) recordUndo(s);
        for (const [id, file] of processedFiles) {
          const asset = working.assets.find((a) => a.id === id);
          if (!asset) continue;
          const target = path.join(this.store.dir(original.id), 'media', path.basename(asset.url));
          await copyFile(file, target);
          newMediaFiles.push(target);
        }
        for (const { asset, file, stem } of speechCache.values()) {
          if (!working.assets.some((a) => a.id === asset.id)) continue;
          if (working.assets.length > 128) throw fail('素材库已满。');
          const target = path.join(this.store.dir(original.id), 'media', asset.id + '.wav');
          await copyFile(file, target);
          newMediaFiles.push(target);
          addOutput(stem + '.wav', '试听本机旁白', 'audio');
        }
        for (const id of bindings) {
          const { asset } = await materializeAttachment({ store: this.store, project: s.project, id });
          working.assets = working.assets.map((a) => (a.id === id ? asset : a));
        }
        if (bindings.size)
          working.attachments = working.attachments.map((a) =>
            bindings.has(a.id) ? { ...a, assetId: a.id } : a
          );
        const toolText = extra
          ? '\n\n' + extra.slice(0, 3500) + (extra.length > 3500 ? '\n…完整文本见 SRT。' : '')
          : '';
        const messages = [
          ...working.messages,
          {
            role: 'user',
            content: b.message,
            assistant: b.assistant,
            assetIds: b.assetIds,
            attachmentIds: b.attachmentIds,
          },
          {
            role: 'assistant',
            assistant: b.assistant,
            executedBy: direct ? 'local' : b.assistant,
            content: plan.reply + toolText,
            actions,
            outputs,
            runId: job.id,
            receipt: [...job.events, { at: Date.now(), text: '处理完成' }],
          },
        ].slice(-200);
        return { ...working, messages };
      });
      saved = true;
      event(changed ? '时间轴已更新，可撤销本轮编辑' : '处理完成');
    } finally {
      await rm(path.join(dir, 'processing'), { recursive: true, force: true });
      if (!saved) await Promise.all(newMediaFiles.map((file) => rm(file, { force: true })));
      if (!saved || !outputs.length) await rm(dir, { recursive: true, force: true });
    }
  }
}
