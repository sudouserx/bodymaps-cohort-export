"""Build one self-contained file you can double-click: dist/cohort-export.html

Inlines the three scripts and the four IBM Plex font files, so the page makes
no request except to Hugging Face for the metadata."""
import base64, pathlib, re
root = pathlib.Path(__file__).parent
html = (root / "index.html").read_text()

def inline_script(m):
    code = (root / m.group(1)).read_text()
    assert "</script" not in code
    return "<script>\n/* " + m.group(1) + " */\n" + code + "\n</script>"

def inline_font(m):
    data = base64.b64encode((root / m.group(1)).read_bytes()).decode()
    return 'url("data:font/woff2;base64,' + data + '")'

html = re.sub(r'<script src="([^"]+)"></script>', inline_script, html)
html, fonts = re.subn(r'url\("(fonts/[^"]+\.woff2)"\)', inline_font, html)
assert fonts == 4, fonts
(root / "dist").mkdir(exist_ok=True)
(root / "dist" / "cohort-export.html").write_text(html)
print("wrote dist/cohort-export.html (%d KB, %d fonts inlined)" % (len(html) // 1024, fonts))
