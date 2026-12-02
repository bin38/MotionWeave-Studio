// Markdown instructions are project data. Never resolve links, include nearby
// files, interpolate environment variables or execute fenced examples.
import { createHash } from 'node:crypto';
import { skillCatalog } from './skills.mjs';
import { fail } from './timeline.mjs';

export function importInstruction(project, markdown) {
  if (typeof markdown !== 'string' || Buffer.byteLength(markdown) > 32768 || markdown.includes('\0'))
    fail('Markdown 技能应为 32 KiB 以内的文本。');
  const text = markdown.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  if (!header) fail('Markdown 技能需要以 --- 包围的 name 和 description。');
  const field = (key) => {
    const lines = header[1].split('\n');
    const i = lines.findIndex((line) => line.startsWith(key + ':'));
    if (i < 0) return '';
    let value = lines[i].slice(key.length + 1).trim();
    if (/^[>|][-+]?$/.test(value)) {
      const continuations = [];
      for (let j = i + 1; j < lines.length && /^\s/.test(lines[j]); j++) continuations.push(lines[j].trim());
      value = continuations.join(' ');
    }
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
      value = value.slice(1, -1);
    return value.trim();
  };
  const name = field('name'),
    description = field('description'),
    instructions = text.slice(header[0].length).trim();
  if (
    !name ||
    name.length > 64 ||
    /[\x00-\x1f]/u.test(name) ||
    !description ||
    description.length > 500 ||
    !instructions
  )
    fail('请提供有效的 name、description 和指令正文。');
  const id = 'md-' + createHash('sha256').update(name).digest('hex').slice(0, 16);
  if (skillCatalog(project).some((s) => s.id === id || s.trigger === name || s.name === name))
    fail('当前工程已有同名技能。');
  if ((project.instructionSkills || []).length + (project.installedSkills || []).length >= 32)
    fail('项目技能数量已达上限。');
  const skill = { id, kind: 'instruction', name, trigger: name, description, instructions };
  return { ...project, instructionSkills: [...(project.instructionSkills || []), skill] };
}

export function requestedInstruction(project, message) {
  const text = message
    .trim()
    .replace(/^(?:请)?(?:使用|执行|运行|应用|调用)\s*(?:技能\s*)?/, '')
    .replace(/[。！!]$/, '')
    .trim();
  return (
    (project.instructionSkills || []).find((s) =>
      [s.id, s.name].some(
        (name) => text === name || text.startsWith(name + '：') || text.startsWith(name + ':')
      )
    ) || null
  );
}
