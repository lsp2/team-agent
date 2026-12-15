"""Create the unpacked-expansion ZIP and matching signed CRX3 from one source."""
from argparse import ArgumentParser
from io import BytesIO
import json
from pathlib import Path
import sys
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))
from app.local_file_extension.crx import sign_crx, verify_crx


def main():
    parser = ArgumentParser()
    parser.add_argument("--signing-key", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    assets = ROOT / "backend/app/local_file_extension/assets"
    manifest = json.loads((assets / "manifest.json").read_text(encoding="utf-8"))
    stream = BytesIO()
    with ZipFile(stream, "w", ZIP_DEFLATED) as bundle:
        for asset in sorted(assets.iterdir()):
            if asset.is_file():
                bundle.write(asset, asset.name)
    archive = stream.getvalue()
    package = sign_crx(archive, args.signing_key.read_bytes(), manifest["key"])
    if verify_crx(package, manifest["key"]) != (manifest["version"], archive):
        raise ValueError("Release version is inconsistent")
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "extension.zip").write_bytes(archive)
    (args.output / "TeamAgent.LocalFiles.crx").write_bytes(package)


if __name__ == "__main__":
    main()
