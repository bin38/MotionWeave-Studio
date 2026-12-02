export function validatedKeys(keys) {
  const bad = (message) => {
    throw Object.assign(Error(message), { status: 400 });
  };
  if (!Array.isArray(keys) || keys.length > 256) bad('单个片段最多支持 256 个关键帧。');
  const fields = ['frame', 'x', 'y', 'scale', 'opacity', 'rotation', 'ease'];
  let last = -1;
  return keys.map((k) => {
    if (
      !k ||
      typeof k !== 'object' ||
      Object.keys(k).length !== fields.length ||
      !fields.every((f) => Object.hasOwn(k, f))
    )
      bad('每个关键帧需要帧号、中心、缩放、透明度、旋转和缓动。');
    if (!Number.isSafeInteger(k.frame) || k.frame <= last || k.frame > 24 * 60 * 60 * 8)
      bad('关键帧编号需要递增且不可重复。');
    if (!['linear', 'smooth', 'hold'].includes(k.ease)) bad('缓动需为 linear、smooth 或 hold。');
    for (const [field, min, max] of [
      ['x', 0, 1],
      ['y', 0, 1],
      ['opacity', 0, 1],
      ['scale', 0.1, 4],
      ['rotation', -3600, 3600],
    ]) {
      if (!Number.isFinite(k[field]) || k[field] < min || k[field] > max)
        bad('关键帧属性 ' + field + ' 越界。');
    }
    last = k.frame;
    return { ...k };
  });
}
