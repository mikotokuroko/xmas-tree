"""Build the double-clickable preview, including painted art and the Blender scene."""
from base64 import b64encode
from pathlib import Path
import json
import re

root = Path(__file__).resolve().parents[1]
public = root / "public"


def encoded(path):
    return b64encode(path.read_bytes()).decode("ascii")


def data_url(path):
    mime = {".woff2": "font/woff2", ".jpg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml"}
    return "data:" + mime[path.suffix] + ";base64," + encoded(path)


def embed_script(match):
    name = match.group(1)
    script = (public / name).read_text()
    if name == "scene.js":
        script = 'window.roomBytes="' + encoded(public / "assets/room.glb") + '";\n' + script
    if name == "ornaments.js":
        sprites = {p.stem: data_url(p) for p in sorted((public / "assets/ornaments").glob("*.webp"))}
        if len(sprites) != 8:
            raise ValueError("Expected all eight painted ornaments")
        script = "window.ornamentImages=" + json.dumps(sprites) + ";\n" + script
    return "<script>" + script.replace("</script", r"<\/script") + "</script>"


html = (public / "index.html").read_text()
css = (public / "style.css").read_text()
for name in ("room.jpg", "curtain.jpg", "paper.svg", "fringe.svg", "wenkai.woff2"):
    css = css.replace("assets/" + name, data_url(public / "assets" / name))
css += "\n/* " + (public / "assets/WenKai-OFL.txt").read_text().replace("*/", "* /") + " */"
html = html.replace('<link rel="stylesheet" href="style.css">', "<style>" + css + "</style>")
html = re.sub(r'<script src="([^"]+)"></script>', embed_script, html)
assert '<script src="' not in html and 'href="style.css"' not in html
preview = root / "Christmas-Tree.html"
temporary = preview.with_suffix(".html.tmp")
temporary.write_text(html)
temporary.replace(preview)
print("Built", preview.name, f"({preview.stat().st_size:,} bytes)")
