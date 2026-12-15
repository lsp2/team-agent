"""Build a Chrome 109 connector ZIP for a particular workspace origin."""

import argparse
import json
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("origin", help="Workspace origin, e.g. http://192.168.1.61:5173")
parser.add_argument("output", type=Path, help="Output ZIP path")
args = parser.parse_args()
origin = urlsplit(args.origin)
if (origin.scheme not in {"http", "https"} or not origin.hostname or origin.username is not None
        or origin.password is not None or origin.path not in ("", "/") or origin.query or origin.fragment):
    parser.error("Specify the workspace origin without a path, credentials, or query")

source = Path(__file__).with_name("connector-example")
catalog = json.loads((source / "team-agent-connector.json").read_text(encoding="utf-8"))
catalog["build_id"] = uuid4().hex
constants = f"const WORKSPACE_ORIGIN = {json.dumps(args.origin.rstrip('/'))};\n"
manifest = {
    "manifest_version": 3,
    "minimum_chrome_version": "109",
    "name": "Team Agent 连接器示例",
    "description": "将示例工具连接到指定的 Team Agent 工作台",
    "version": catalog["version"],
    "permissions": ["storage", "activeTab"],
    "background": {"service_worker": "background.js"},
    "content_scripts": [{"matches": [f"{origin.scheme}://{origin.hostname}/*"], "js": ["content.js"]}],
    "action": {"default_popup": "popup.html"},
}
with ZipFile(args.output, "w", ZIP_DEFLATED) as bundle:
    bundle.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False))
    bundle.writestr("team-agent-connector.json", json.dumps(catalog, ensure_ascii=False))
    for name in ("background.js", "content.js", "popup.js"):
        prefix = constants
        if name == "content.js":
            prefix += f"const CONNECTOR_ID = {json.dumps(catalog['id'])};\n"
            prefix += f"const CONNECTOR_BUILD = {json.dumps(catalog['build_id'])};\n"
        bundle.writestr(name, prefix + (source / name).read_text(encoding="utf-8"))
    bundle.write(source / "popup.html", "popup.html")
