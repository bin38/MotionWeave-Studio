import { editTimeline, fail, isText, stringValue } from './timeline.mjs';
import { runSkill, skillCatalog } from './skills.mjs';

const help = '可以输入“添加标题「夏日」”“把选中片段提前 4 帧”“改成「定格」”，或输入当前工程中已启用的技能触发词。';
const amount = '(\\d+(?:\\.\\d+)?|[零一二两三四五六七八九十]+)';
const relative = new RegExp('^(.*?)(提前|推迟|延后|延迟|前移|后移|往前移|往后移)\\s*' + amount + '\\s*(帧|秒)$');
const absolute = new RegExp('^(.*?)(?:移到|移动到|放到)\\s*第?\\s*' + amount + '\\s*(帧|秒)$');
const length = new RegExp('^(.*?)时长(?:设为|改为|改成|设成|调整为|设置为)\\s*' + amount + '\\s*(帧|秒)$');

function frames(value, unit, fps) {
  const digits = '零一二三四五六七八九';
  let n = Number(value);
  if (Number.isNaN(n)) {
    const s = value.replaceAll('两', '二');
    if (/^[一二三四五六七八九]?十[一二三四五六七八九]?$/.test(s)) {
      const [tens, ones] = s.split('十');
      n = 10 * (tens ? digits.indexOf(tens) : 1) + (ones ? digits.indexOf(ones) : 0);
    } else if (s.length === 1) n = digits.indexOf(s);
  }
  if (!Number.isFinite(n) || n < 0 || (unit === '帧' && !Number.isInteger(n))) fail('请给出有效的帧数或秒数');
  return unit === '秒' ? Math.round(n * fps) : n;
}

function unquote(s) {
  const pairs = [['「', '」'], ['“', '”'], ['"', '"'], ["'", "'"]];
  const pair = pairs.find(([first, last]) => s.startsWith(first) && s.endsWith(last));
  return pair ? s.slice(1, -1) : s;
}

function target(project, selected, prefix) {
  const key = prefix.trim().replace(/^(?:把|将)\s*/, '').trim();
  if (!key || /^(?:当前|选中|所选)(?:的)?(?:这个|该)?(?:片段|标题|文字|关键词|动效)?$/.test(key)) {
    const clip = project.clips.find(c => c.id === selected);
    if (!clip) fail('请先在时间轴选中一个片段，或在指令中写出片段名称。');
    return clip;
  }
  const name = unquote(key.replace(/^(?:标题|片段|动效|关键词)(?=[「“"'])/, ''));
  const matches = project.clips.filter(c => c.id === name || c.text === name ||
    (c.assetId && project.assets.some(a => a.id === c.assetId && a.name === name)));
  if (matches.length !== 1) fail(matches.length > 1 ? '有多个同名片段，请先选中目标。' : '当前工程中找不到指定的片段。');
  return matches[0];
}

export function localChat(project, message, clipId) {
  const clean = stringValue(message, '消息', 4000, true).replace(/^请(?:帮我)?\s*|^帮我\s*/, '')
    .replace(/[。！!]$/, '').trim();
  const info = reply => ({ reply, ops: [], handled: true });
  function command(op, reply) {
    try {
      if (op.type === 'runSkill') runSkill(project, op);
      else editTimeline(project, op);
      return { reply, ops: [op], handled: true };
    } catch (error) {
      return info(error.message);
    }
  }

  const skills = skillCatalog(project);
  const skillName = clean.replace(/^(?:使用|运行|执行|应用|调用)\s*(?:技能\s*)?/, '');
  const skill = skills.find(s => s.trigger === skillName || s.id === skillName);
  if (skill) {
    if (!project.skillIds.includes(skill.id)) return info(`当前工程尚未启用“${skill.name}”，可在技能面板启用。`);
    const op = { type: 'runSkill', skillId: skill.id };
    if (clipId) op.clipId = clipId;
    return command(op, `已运行“${skill.name}”。`);
  }
  if (/^(?:运行|执行|调用)\s*(?:技能\s*)?/.test(clean) || /^(?:使用|应用)\s*技能/.test(clean)) {
    return info('当前工程中没有这个技能。请在技能面板核对本项目的触发词。');
  }
  if (/^(?:帮助|使用说明|你会什么|你能做什么|怎么用)[？?]?$/.test(clean)) return info(help);
  if (/^(?:技能|列出技能|已启用的技能|有哪些技能)[？?]?$/.test(clean)) {
    const enabled = skills.filter(s => project.skillIds.includes(s.id));
    return info(enabled.length ? '此工程已启用：' + enabled.map(s => s.trigger).join('、') + '。' : '此工程尚未启用技能。');
  }
  if (/^(?:工程概览|时间轴概览|项目概览|当前工程|查看时间轴|总结时间轴)[？?]?$/.test(clean)) {
    const end = project.clips.reduce((frame, c) => Math.max(frame, c.start + c.duration), 0);
    return info(`“${project.name}”有 ${project.clips.length} 个片段、${project.assets.length} 项素材，时间轴长 ${end} 帧（${+(end/project.fps).toFixed(2)} 秒）。`);
  }

  let match = clean.match(/^(?:添加|加上|加入|新增|创建|插入|加)(?:一个|一段|个)?(标题|逐字字幕|字幕|关键词|弹字|动效)\s*[:：]?\s*(.+)$/s);
  if (match) {
    if (match[1] === '逐字字幕') return info('当前离线指令仅支持新建静态文字或弹字。请提供逐字时码后分段编排。');
    const motion = ['关键词', '弹字', '动效'].includes(match[1]);
    return command({ type: motion ? 'addMotion' : 'addTitle', text: unquote(match[2].trim()) }, motion ? '已在 V2 添加弹字片段。' : '已在 V2 添加标题。');
  }
  try {
    if ((match = clean.match(/^(?:把|将)?(?:弹性|弹字)?峰值(?:改为|改成|设为|调整为|设置为)?\s*(\d+(?:\.\d+)?)\s*[%％]$/))) {
      const clip = target(project, clipId, '');
      if (clip.effect !== 'pop' && !(clip.kind === 'motion' && clip.effect === undefined)) return info('请先选择带弹入动效的片段。');
      const peak = Number(match[1]) / 100;
      return command({ type: 'style', clipId: clip.id, pop: { peak } }, `已将所选弹字的峰值改为 ${match[1]}%。`);
    }
    if ((match = clean.match(relative))) {
      const [, prefix, direction, count, unit] = match;
      const clip = target(project, clipId, prefix);
      const sign = ['提前', '前移', '往前移'].includes(direction) ? -1 : 1;
      const start = clip.start + sign * frames(count, unit, project.fps);
      return command({ type: 'move', clipId: clip.id, start }, `已将片段移到第 ${start} 帧。`);
    }
    if ((match = clean.match(absolute))) {
      const clip = target(project, clipId, match[1]);
      const start = frames(match[2], match[3], project.fps);
      return command({ type: 'move', clipId: clip.id, start }, `已将片段移到第 ${start} 帧。`);
    }
    if ((match = clean.match(length))) {
      const clip = target(project, clipId, match[1].replace(/的$/, ''));
      const duration = frames(match[2], match[3], project.fps);
      return command({ type: 'trim', clipId: clip.id, duration }, `已将片段时长设为 ${duration} 帧。`);
    }
    if ((match = clean.match(/^(.*?)(?:改成|改为|改字为|改字成)\s*[:：]?\s*(.+)$/s))) {
      const clip = target(project, clipId, match[1]);
      if (!isText(clip)) return info('请选择需要改字的标题或动效片段。');
      return command({ type: 'setText', clipId: clip.id, text: unquote(match[2].trim()) }, '已更新文字。');
    }
    if ((match = clean.match(/^删除\s*(.+)$/))) {
      const clip = target(project, clipId, match[1]);
      return command({ type: 'remove', clipId: clip.id }, '已删除片段。');
    }
  } catch (error) {
    return info(error.message);
  }
  return { reply: help, ops: [], handled: false };
}
