"""Extract bounded text from named Office Open XML parts without opening Office."""
import json
import posixpath
import re
import sys
import zipfile
import xml.etree.ElementTree as ET

MAX_PART = 4 * 1024 * 1024
MAX_TOTAL = 24 * 1024 * 1024
MAX_TEXT = 24000


class Parts:
    def __init__(self, archive):
        self.archive = archive
        self.remaining = MAX_TOTAL
        names = archive.namelist()
        if len(names) > 4000 or len(names) != len(set(names)) or "[Content_Types].xml" not in names:
            raise ValueError("Office 工程目录无效")

    def read(self, name):
        entry = self.archive.getinfo(name)
        limit = min(MAX_PART, self.remaining)
        if entry.file_size > limit or entry.flag_bits & 1:
            raise ValueError("文档部件过大或受密码保护")
        with self.archive.open(entry) as part:
            data = part.read(limit + 1)
        if len(data) > limit:
            raise ValueError("文档解压内容过大")
        self.remaining -= len(data)
        # Decode before checking so a UTF-16 or UTF-32 XML declaration
        # cannot hide its DTD or its entity declarations behind zero bytes.
        if data.startswith((b'\xff\xfe\x00\x00', b'\x00\x00\xfe\xff')):
            xml = data.decode("utf-32")
        elif data.startswith((b'\xff\xfe', b'\xfe\xff')):
            xml = data.decode("utf-16")
        else:
            xml = data.decode("utf-8-sig")
        if "\x00" in xml or "<!DOCTYPE" in xml.upper() or "<!ENTITY" in xml.upper():
            raise ValueError("不支持这种 XML 声明")
        return ET.fromstring(xml)


class Text:
    def __init__(self):
        self.parts = []
        self.remaining = MAX_TEXT
        self.truncated = False

    def add(self, chunk):
        if len(chunk) > self.remaining:
            self.truncated = True
        piece = chunk[:self.remaining]
        self.parts.append(piece)
        self.remaining -= len(piece)

    def paragraphs(self, doc):
        for paragraph in doc.iterfind(".//{*}p"):
            if not self.remaining:
                self.truncated = True
                break
            for node in paragraph.iterfind(".//{*}t"):
                self.add(node.text or "")
                if not self.remaining:
                    self.truncated = True
                    break
            self.add("\n")


def ordered_parts(parts, main, selector, pattern):
    """Follow only explicitly matched in-package parts in document order."""
    header = parts.read(main)
    directory, filename = posixpath.split(main)
    rels = parts.read(directory + "/_rels/" + filename + ".rels")
    paths = {}
    for rel in rels:
        if rel.get("TargetMode", "").lower() == "external":
            continue
        target = rel.get("Target", "")
        joined = target[1:] if target.startswith("/") else posixpath.join(directory, target)
        part = posixpath.normpath(joined)
        if re.fullmatch(pattern, part):
            paths[rel.get("Id")] = part
    result = []
    for node in header.iterfind(selector):
        rid = next((v for k, v in node.attrib.items() if k.endswith("}id")), None)
        if rid in paths:
            result.append((node.get("name"), paths[rid]))
    return result


def extract(archive, ext):
    parts, output = Parts(archive), Text()
    if ext == "docx":
        output.paragraphs(parts.read("word/document.xml"))
        return output, "Word 文档"
    if ext == "pptx":
        numbered = ordered_parts(parts, "ppt/presentation.xml", ".//{*}sldId", r"ppt/slides/slide[0-9]+\.xml")
        if not numbered:
            raise ValueError("未找到幻灯片")
        output.truncated = len(numbered) > 16
        for number, (_, name) in enumerate(numbered[:16], 1):
            if not output.remaining:
                output.truncated = True
                break
            output.add("第 %d 张\n" % number)
            output.paragraphs(parts.read(name))
            output.add("\n")
        return output, "演示文稿 · %d 张" % len(numbered)
    shared = []
    if "xl/sharedStrings.xml" in archive.namelist():
        for node in parts.read("xl/sharedStrings.xml").findall("{*}si"):
            shared.append("".join(t.text or "" for t in node.iterfind(".//{*}t"))[:MAX_TEXT])
    numbered = ordered_parts(parts, "xl/workbook.xml", ".//{*}sheet", r"xl/worksheets/sheet[0-9]+\.xml")
    if not numbered:
        raise ValueError("未找到工作表")
    output.truncated = len(numbered) > 8
    for number, (sheet_name, name) in enumerate(numbered[:8], 1):
        if not output.remaining:
            output.truncated = True
            break
        rows = parts.read(name).findall(".//{*}row")
        output.add("工作表 " + (sheet_name or str(number)) + "\n")
        output.truncated |= len(rows) > 180
        for row in rows[:180]:
            if not output.remaining:
                output.truncated = True
                break
            cells = row.findall("{*}c")
            output.truncated |= len(cells) > 32
            for i, cell in enumerate(cells[:32]):
                value = cell.findtext("{*}v", "")
                if cell.get("t") == "s" and value.isdigit() and len(value) <= 10 and int(value) < len(shared):
                    value = shared[int(value)]
                elif cell.get("t") == "inlineStr":
                    value = "".join(t.text or "" for t in cell.iterfind(".//{*}t"))
                output.add(("\t" if i else "") + cell.get("r", "") + "=")
                output.add(value)
                if not output.remaining:
                    output.truncated = True
                    break
            output.add("\n")
    return output, "工作簿 · %d 张表" % len(numbered)


try:
    with zipfile.ZipFile(sys.argv[1]) as archive:
        text, summary = extract(archive, sys.argv[2])
    print(json.dumps({"text": "".join(text.parts).strip(), "summary": summary, "truncated": text.truncated}, ensure_ascii=False))
except (ValueError, OSError, KeyError, RuntimeError, ET.ParseError, zipfile.BadZipFile):
    sys.exit(2)
