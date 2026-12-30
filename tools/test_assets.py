"""Check packaged assets without a browser or dependencies."""
from pathlib import Path
import re
import xml.etree.ElementTree as ET

root = Path(__file__).resolve().parents[1] / "payload/www"
svg = ET.parse(root / "icons.svg").getroot()
symbols = {node.attrib["id"] for node in svg if node.tag.endswith("symbol")}
assert len(symbols) >= 25
# Icons named in the page's markup, icon('Name') calls, the device-type icon table, the CONTROLS table's
# icon column, and the glyphs passed to the link, row and tool helpers.
go_html = (root / "go.html").read_text()
go = (root / "go.js").read_text()
go_references = set(re.findall(r'(?:icons.svg)?#(icon-[\w]+)', go_html))
go_references.update("icon-" + name for name in re.findall(r"icon\('([\w]+)'\)", go))
go_references.update("icon-" + name for name in re.findall(r"\w+\s*\|\|\s*'([A-Z]\w+)'\)", go))
controls_table = go[go.index("const CONTROLS = ["):go.index("const norm =")]
go_references.update("icon-" + name for name in re.findall(r"\['[^']+','[^']+','([^']+)',\[", controls_table))
table = go[go.index("const DEVICE_ICONS"):].split("\n")[0]
go_references.update("icon-" + name for name in re.findall(r":\s*'([A-Z]\w+)'", table))
go_references.update("icon-" + name for name in re.findall(r"\['#/[^']*','([A-Z]\w+)'", go))
go_references.update("icon-" + name for name in re.findall(r"(?:actionRow|rowTool|tool)\([^\n]*?,\s*'([A-Z]\w+)',", go))
assert len(go_references) >= 25, go_references
assert go_references <= symbols, go_references - symbols
# The tabs are hidden while unpaired, and the page is a single column, so nothing is left beside the pairing form.
css = (root / "go.css").read_text()
assert "[hidden]{display:none!important}" in css and ".app{max-width:520px;margin:auto;" in css and "flex-direction:column}" in css
print(f"Valid SVG XML; {len(go_references)} referenced icons present; unpaired layout is one full-width column")
