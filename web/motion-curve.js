// Shared by the browser and generated motion pages. Pure, seekable, no mutable clock.
export function sampleMotion(keys, frame) {
  if (!keys?.length) return null;
  let left = keys[0],
    right = keys[0];
  if (frame >= keys.at(-1).frame) {
    left = right = keys.at(-1);
  } else if (frame > left.frame) {
    for (let i = 1; i < keys.length; i++) {
      right = keys[i];
      if (frame < right.frame) break;
      left = right;
    }
  }
  let t =
    right.frame === left.frame
      ? 0
      : Math.max(0, Math.min(1, (frame - left.frame) / (right.frame - left.frame)));
  if (left.ease === 'hold') t = 0;
  else if (left.ease === 'smooth') t = t * t * (3 - 2 * t);
  const sample = {};
  for (const prop of ['x', 'y', 'scale', 'opacity', 'rotation'])
    sample[prop] = left[prop] + (right[prop] - left[prop]) * t;
  return sample;
}
