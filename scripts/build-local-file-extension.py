"""Build the Chrome 109 local-file extension ZIP without a signing key."""
from argparse import ArgumentParser
from io import BytesIO
import json
from pathlib import Path
import sys
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    assets = ROOT / "backend/app/local_file_extension/assets"
    manifest = json.loads((assets / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("manifest_version") != 3 or not manifest.get("key"):
        parser.error("Preserve the existing manifest public key to keep the extension ID")
    stream = BytesIO()
    with ZipFile(stream, "w", ZIP_DEFLATED) as bundle:
        for asset in sorted(assets.iterdir()):
            if asset.is_file():
                bundle.write(asset, asset.name)
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "extension.zip").write_bytes(stream.getvalue())


if __name__ == "__main__":
    main()
