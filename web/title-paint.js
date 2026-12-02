// Length units are output pixels; native .room converts them to 1080p points on export.
export const defaultType = Object.freeze({
  fontFamily: 'PingFang SC',
  bold: true,
  outlineWidth: 0,
  outlineColor: '#000000',
  shadowOpacity: 0,
  shadowBlur: 0,
  shadowOffsetY: 0,
  shadowColor: '#000000',
});
function fail(message) {
  throw Object.assign(new Error(message), { status: 400 });
}
export function typographyStyle(patch, prior = defaultType) {
  if (
    !patch ||
    typeof patch !== 'object' ||
    Array.isArray(patch) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(patch)) ||
    !Object.keys(patch).length
  )
    fail('请选择有效的标题排版参数');
  for (const key of Object.keys(patch))
    if (!Object.hasOwn(defaultType, key)) fail('标题排版含未知字段：' + key);
  const out = { ...defaultType, ...prior, ...patch };
  if (
    typeof out.fontFamily !== 'string' ||
    out.fontFamily.length > 80 ||
    !/^([\p{L}\p{N}][\p{L}\p{M}\p{N} -]*)$/u.test(out.fontFamily) ||
    out.fontFamily.trim() !== out.fontFamily
  )
    fail('字体名称只能包含文字、数字、空格或连字符');
  if (typeof out.bold !== 'boolean') fail('字重须为粗体或常规');
  for (const key of ['outlineColor', 'shadowColor']) {
    if (typeof out[key] !== 'string' || !/^#[0-9A-Fa-f]{6}$/.test(out[key]))
      fail('标题效果颜色需为六位十六进制色值');
    out[key] = out[key].toUpperCase();
  }
  for (const [key, max] of [
    ['outlineWidth', 30],
    ['shadowOpacity', 1],
    ['shadowBlur', 80],
    ['shadowOffsetY', 80],
  ]) {
    if (!Number.isFinite(out[key]) || out[key] < 0 || out[key] > max)
      fail('标题效果参数 ' + key + ' 超出范围');
  }
  return out;
}

export function titlePaint(clip) {
  const t = clip.typography ? typographyStyle(clip.typography) : defaultType;
  const rgb = [1, 3, 5].map((i) => parseInt(t.shadowColor.slice(i, i + 2), 16));
  const family = t.fontFamily === 'system-ui' ? 'system-ui' : "'" + t.fontFamily + "'";
  return {
    fontFamily: family + ",'Noto Sans CJK SC',sans-serif",
    fontWeight: t.bold ? '700' : '400',
    webkitTextStroke: t.outlineWidth ? 2 * t.outlineWidth + 'px ' + t.outlineColor : '0px transparent',
    paintOrder: 'stroke fill',
    filter: t.shadowOpacity
      ? 'drop-shadow(0px ' +
        t.shadowOffsetY +
        'px ' +
        t.shadowBlur / 2 +
        'px rgba(' +
        [...rgb, t.shadowOpacity].join(',') +
        '))'
      : 'none',
  };
}
export function titlePaintCss(clip, nativeEditableText = false) {
  const p = titlePaint(clip);
  const shadow =
    nativeEditableText && p.filter !== 'none'
      ? 'text-shadow:' + p.filter.slice(12, -1)
      : 'filter:' + p.filter;
  return (
    'font-family:' +
    p.fontFamily +
    ';font-weight:' +
    p.fontWeight +
    ';-webkit-text-stroke:' +
    p.webkitTextStroke +
    ';paint-order:' +
    p.paintOrder +
    ';' +
    shadow
  );
}
