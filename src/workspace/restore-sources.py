"""Restore inert project-owned sources, never executable profiles or skills."""
import collections
import hashlib
import json
import re
import stat
import sys
import zipfile
from pathlib import Path

archive, stage, spec, limit = sys.argv[1:]
budget = int(limit)
forbidden = {"skills", "node_modules", "auth.json", "credentials.json", "skill.md", "agents.md", "claude.md"}
with zipfile.ZipFile(archive) as z:
    occurrences = collections.Counter(i.filename for i in z.infolist())
    for branch in json.loads(Path(spec).read_text()):
        root = Path(stage) / "workbenches" / branch["newId"] / ("workspace/project" if branch["engine"] == "openmotion" else "source")
        root.mkdir(parents=True, exist_ok=False)
        for record in branch["files"]:
            rel = record["path"]
            parts = rel.split("/")
            if not rel or len(rel)>360 or any(not p or p in {".",".."} or p.lower() in forbidden or re.search(r'[\\:\x00-\x1f]',p) for p in parts):
                raise ValueError("path")
            if any(p.startswith(".") for p in parts) and rel not in {".hyperframes/studio-motion.json",".hyperframes/studio-manual-edits.json"}:
                raise ValueError("hidden path")
            name = "native/"+branch["id"]+"/"+rel
            if occurrences[name] != 1 or not re.fullmatch("[0-9a-f]{64}",record["sha256"]):
                raise ValueError("entry")
            info=z.getinfo(name)
            if info.flag_bits & 1 or info.is_dir() or stat.S_ISLNK(info.external_attr>>16) or info.file_size!=record["bytes"] or info.file_size>budget:
                raise ValueError("size")
            budget-=info.file_size
            dest=root.joinpath(*parts)
            dest.parent.mkdir(parents=True, exist_ok=True)
            h=hashlib.sha256()
            with z.open(info) as src, dest.open("xb") as out:
                size=0
                while True:
                    chunk=src.read(131072)
                    if not chunk: break
                    size+=len(chunk)
                    if size>info.file_size:raise ValueError("expanded size")
                    h.update(chunk)
                    out.write(chunk)
            if h.hexdigest()!=record["sha256"]:raise ValueError("digest")
        expected={"editroom":"Timeline.room","openmotion":"index.html","openfilm":"film.html"}[branch["engine"]]
        if not (root/expected).is_file():raise ValueError("entrypoint")
