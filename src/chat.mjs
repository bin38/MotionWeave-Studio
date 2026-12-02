import { localChat, skillCatalog } from './domain/index.mjs';
import { requestedInstruction } from './domain/instructions.mjs';
import { fail } from './store.mjs';

export function providerFromEnv(env = process.env) {
  if (!env.MOTIONWEAVE_MODEL_URL || !env.MOTIONWEAVE_MODEL) return null;
  const url = new URL(env.MOTIONWEAVE_MODEL_URL);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password)
    throw Error('模型地址须使用 HTTPS，本机模型也可使用 HTTP。');
  return { url: url.href, model: env.MOTIONWEAVE_MODEL, key: env.MOTIONWEAVE_MODEL_KEY };
}
export async function planChat(project, message, clipId, provider, playheadFrame) {
  if (typeof message !== 'string' || !message.trim() || message.length > 4000)
    throw fail('消息须为 1 至 4000 个字符。');
  if (clipId && !project.clips.some((c) => c.id === clipId)) throw fail('选中的片段不属于这个工程。');
  const requested = requestedInstruction(project, message);
  if (requested) {
    if (!project.skillIds.includes(requested.id))
      return { reply: '请先在当前工程启用「' + requested.name + '」。', ops: [] };
    if (!provider) return { reply: '此 Markdown 技能需要对话模型。请配置模型服务后再使用。', ops: [] };
  } else {
    const local = localChat(project, message.trim(), clipId, playheadFrame);
    if (!provider || local.handled) return local;
  }
  const skills = skillCatalog(project)
    .filter((s) => project.skillIds.includes(s.id))
    .map(({ id, name, description }) => ({ id, name, description }));
  const context = {
    fps: project.fps,
    clips: project.clips,
    assets: project.assets.map(({ id, name, kind, durationFrames }) => ({ id, name, kind, durationFrames })),
    selectedClipId: clipId || null,
    skills,
    ...(requested ? { requestedSkill: { name: requested.name, instructions: requested.instructions } } : {}),
  };
  const instructions =
    '你是中文剪辑师。只提议对当前工程的修改。输出 JSON 对象 {reply,ops}。时间用从零开始的整数帧。可用 split(clipId,at), duplicate(clipId,start?), rippleDelete(clipId), closeGap(clipId), mediaStyle(clipId,volume,muted,opacity,scale,x,y), move(clipId,start), trim(clipId,start,duration), setText(clipId,text), remove(clipId), addTitle/addMotion(text,start,duration), addAsset(assetId,start,duration), style(clipId,color,fontSize,x,y,pop{from,peak,peakFrame,settleFrame}), runSkill(skillId,clipId)。操作名写入 type。只有当前 skills 列出的技能可用。不调用操作系统或外部工具。询问与解释用空 ops。';
  const messages = [
    { role: 'system', content: instructions },
    { role: 'user', content: JSON.stringify(context) },
    ...project.messages.slice(-10).map(({ role, content }) => ({ role, content })),
    { role: 'user', content: message },
  ];
  let res;
  try {
    res = await fetch(provider.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(provider.key ? { authorization: 'Bearer ' + provider.key } : {}),
      },
      body: JSON.stringify({ model: provider.model, messages, stream: false }),
      signal: AbortSignal.timeout(45000),
      redirect: 'error',
    });
  } catch {
    throw fail('模型连接失败或超时，工程未更改。', 502);
  }
  if (!res.ok) throw fail('模型服务返回 HTTP ' + res.status + '，工程未更改。', 502);
  try {
    const payload = await res.json(),
      content = payload.choices[0].message.content;
    const plan = JSON.parse(
      content
        .trim()
        .replace(/^\x60\x60\x60(?:json)?\s*/i, '')
        .replace(/\s*\x60\x60\x60$/, '')
    );
    if (
      typeof plan.reply !== 'string' ||
      !plan.reply.trim() ||
      plan.reply.length > 6000 ||
      !Array.isArray(plan.ops) ||
      plan.ops.length > 40
    )
      throw Error();
    return { reply: plan.reply, ops: plan.ops };
  } catch {
    throw fail('模型未返回有效的编辑计划，工程未更改。', 502);
  }
}
