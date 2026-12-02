import { editTimeline, fail, objectWithKeys, stringValue, validateOp } from './timeline.mjs';

// The catalog contains recipes made of the same data-only operations as the
// timeline. A recipe never names a file, executable, model, network or plugin.
const BUILTIN = [{
  id: 'keyword-pop', name: '关键词弹字', description: '为所选文字应用弹入动效和青色高亮。',
  trigger: '关键词弹字', ops: [{ type: 'style', clipId: '$selected', effect: 'pop', color: '#7CE6FA' }]
}];
const macroOps = new Set(['style', 'setText', 'move', 'trim', 'addTitle', 'addMotion']);
const MAX_LOCAL_SKILLS = 32;

function definitions(project) {
  return [...BUILTIN, ...(project?.installedSkills ?? []), ...(project?.instructionSkills ?? [])];
}

export function skillCatalog(project) {
  return definitions(project).map(({ id, name, description, trigger, kind }) => ({ id, name, description, trigger, ...(kind ? {kind} : {}) }));
}

export function setSkills(project, ids) {
  const allowed = new Set(definitions(project).map(s => s.id));
  if (!Array.isArray(ids) || ids.length > allowed.size || new Set(ids).size !== ids.length ||
      ids.some(id => !allowed.has(id))) fail('启用列表包含重复或不属于当前工程的技能');
  return { ...project, skillIds: [...ids] };
}

export function installSkill(project, definition) {
  objectWithKeys(definition, ['id', 'name', 'description', 'trigger', 'ops'], '技能声明');
  if (typeof definition.id !== 'string' || !/^local-[a-z0-9][a-z0-9-]{0,47}$/.test(definition.id)) {
    fail('自定义技能 ID 必须以 local- 开头，只能使用小写字母、数字和连字符');
  }
  const current = definitions(project);
  if ((project.installedSkills?.length ?? 0)+(project.instructionSkills?.length ?? 0) >= MAX_LOCAL_SKILLS) fail('此工程的自定义技能已达上限');
  const name = stringValue(definition.name, '技能名称', 64);
  const description = stringValue(definition.description, '技能说明', 240);
  const trigger = stringValue(definition.trigger, '触发词', 64);
  if (current.some(s => s.id === definition.id)) fail('此工程已存在同 ID 的技能');
  if (current.some(s => s.trigger === trigger || s.id === trigger || s.trigger === definition.id)) {
    fail('技能 ID 或触发词与当前工程的技能冲突');
  }
  if (!Array.isArray(definition.ops) || !definition.ops.length || definition.ops.length > 12) {
    fail('每个技能需要 1 至 12 个本地编辑动作');
  }
  const ops = definition.ops.map(op => {
    if (!macroOps.has(op?.type)) fail('技能只能包含允许的本地编辑动作');
    validateOp(op, true);
    return structuredClone(op);
  });
  const skill = { id: definition.id, name, description, trigger, ops };
  if (Buffer.byteLength(JSON.stringify(skill), 'utf8') > 16_384) fail('技能声明超过 16 KiB');
  return { ...project, installedSkills: [...(project.installedSkills ?? []), skill] };
}

export function runSkill(project, op) {
  objectWithKeys(op, ['type', 'skillId', 'clipId']);
  const skill = definitions(project).find(s => s.id === op.skillId);
  if (!skill) fail('此工程没有安装该技能');
  if (!project.skillIds.includes(skill.id)) fail('此工程尚未启用该技能');
  if (skill.kind === 'instruction') fail('这项技能通过对话模型按需读取。');
  return skill.ops.reduce((p, action) => {
    const target = action.clipId === '$selected';
    if (target && !op.clipId) fail('请先选中时间轴上的片段');
    if (!macroOps.has(action.type)) fail('技能包含不支持的编辑动作');
    validateOp(action, true);
    return editTimeline(p, target ? { ...action, clipId: op.clipId } : action);
  }, project);
}
