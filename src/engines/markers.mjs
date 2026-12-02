import { escapeHtml } from './timeline.mjs';

function seconds(value) {
  const match = /^(\d+)(?:\/(\d+))?s$/.exec(value);
  if (!match) throw Error('上游 FCPXML 的时码格式有变。');
  return Number(match[1]) / Number(match[2] || 1);
}

// FCPXML 1.10 attaches a marker to an item in the primary story. Its time
// is local to that item (including its source in-point), not the project.
export function embedMarkers(xml, format, project) {
  const markers = project.markers ?? [];
  if (!markers.length) return xml;
  if (format === 'premiere-xml') {
    const rows = markers.map(
      (m) => `    <marker><name>${escapeHtml(m.label)}</name><in>${m.frame}</in><out>-1</out></marker>`
    );
    return xml.replace('  </sequence>', rows.join('\n') + '\n  </sequence>');
  }
  if (format !== 'fcpxml') return xml;
  const pattern = /^ {12}<(clip|gap) ([^>]+)>([\s\S]*?)^ {12}<\/\1>/gm;
  return xml.replace(pattern, (whole, tag, attrs, contents) => {
    const field = (key) =>
      seconds(new RegExp('(?:^| )' + key + '="([^"]+)"').exec(attrs)?.[1] ?? '0s') * project.fps;
    const offset = Math.round(field('offset')),
      end = offset + Math.round(field('duration')),
      sourceStart = Math.round(field('start'));
    const inside = markers.filter((m) => m.frame >= offset && m.frame < end);
    if (!inside.length) return whole;
    const rows = inside.map(
      (m) =>
        `              <marker start="${sourceStart + m.frame - offset}/${project.fps}s" duration="1/${
          project.fps
        }s" value="${escapeHtml(m.label)}"/>`
    );
    return `            <${tag} ${attrs}>${contents}${rows.join('\n')}\n            </${tag}>`;
  });
}
