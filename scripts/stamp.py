#!/usr/bin/env python3
"""Cache-bust a built copy of docs/ before deploying (static hosts cache JS/CSS for an hour).

Usage: python3 scripts/stamp.py <folder>
Appends ?v=<content hash> to every local import, script, stylesheet and wasm URL, so a new
deploy can never mix new HTML with old cached modules. Run it on the deploy copy, not on docs/.
"""
import hashlib, pathlib, re, sys

root = pathlib.Path(sys.argv[1])
files = sorted(p for p in root.iterdir() if p.is_file())
digest = hashlib.sha256()
for p in files:
    digest.update(p.name.encode()); digest.update(p.read_bytes())
v = digest.hexdigest()[:10]

edits = {
    "index.html": [(r'(href|src)="(\./[a-z_.-]+\.(?:css|js))"', rf'\1="\2?v={v}"')],
    "app.js": [(r'from "(\./[a-z_.-]+\.js)"', rf'from "\1?v={v}"')],
    "cue.js": [(r'from "(\./[a-z_.-]+\.js)"', rf'from "\1?v={v}"')],
    "desk.js": [(r'from "(\./[a-z_.-]+\.js)"', rf'from "\1?v={v}"')],
    "google.js": [(r'from "(\./[a-z_.-]+\.js)"', rf'from "\1?v={v}"')],
    "calling.js": [(r'from "(\./[a-z_.-]+\.js)"', rf'from "\1?v={v}"')],
    "calling-ui.js": [(r'from "(\./[a-z_.-]+\.js)"', rf'from "\1?v={v}"')],
    "ladder_desk.js": [(r"new URL\('ladder_desk_bg\.wasm', import\.meta\.url\)", rf"new URL('ladder_desk_bg.wasm?v={v}', import.meta.url)")],
}
for name, rules in edits.items():
    path = root / name
    text = path.read_text()
    for pattern, repl in rules:
        text, n = re.subn(pattern, repl, text)
        if not n:
            sys.exit(f"stamp: nothing to stamp in {name}")
    path.write_text(text)
print("stamped", v)
