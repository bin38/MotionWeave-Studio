// Fixed PDFKit reader for osascript on macOS. The PDF path is a separate argument.
ObjC.import('PDFKit');
ObjC.import('AppKit');
function run(argv) {
  const document = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0]));
  const pages = Number(document.pageCount);
  if (!pages || document.isLocked) throw Error('无法读取此 PDF。');
  const sections = [];
  let remaining = 24000;
  let truncated = pages > 20;
  for (let i = 0; i < Math.min(pages, 20); i++) {
    const content = ObjC.unwrap(document.pageAtIndex(i).string) || '';
    if (!content.trim()) continue;
    if (content.length > remaining) truncated = true;
    sections.push('第 ' + (i + 1) + ' 页\n' + content.slice(0, remaining));
    remaining -= Math.min(remaining, content.length);
    if (!remaining) {
      truncated = true;
      break;
    }
  }
  const page = document.pageAtIndex(0);
  const image = page.thumbnailOfSizeForBox($.NSMakeSize(640, 640), 1);
  const bitmap = $.NSBitmapImageRep.imageRepWithData(image.TIFFRepresentation);
  bitmap.representationUsingTypeProperties(3, $({})).writeToFileAtomically(argv[1], true);
  return JSON.stringify({ pages: pages, text: sections.join('\n\n').slice(0, 24000), truncated: truncated });
}
