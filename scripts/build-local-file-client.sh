#!/usr/bin/env bash
set -euo pipefail
if [[ $# -ne 4 ]]; then
    printf '%s\n' "Usage: $0 <Office templates> <signed extension build> <dependency sources> <output>" >&2
    exit 2
fi

root=$(cd -- "$(dirname -- "$0")/.." && pwd)
templates=$(realpath -- "$1")
extension=$(realpath -- "$2")
deps=$(realpath -- "$3")
mkdir -p -- "$4"
output=$(realpath -- "$4")
cpp=${CXX:-i686-w64-mingw32-g++}
cc=${CC:-i686-w64-mingw32-gcc}
res=${WINDRES:-i686-w64-mingw32-windres}
python=${PYTHON:-"$root/backend/.venv/bin/python"}
src="$root/native/local-file-processor"
manifest="$root/backend/app/local_file_extension/assets/manifest.json"
version=$("$python" -c 'import json,sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["version"])' "$manifest")

(cd "$deps" && sha256sum --check "$src/deps.sha256")
"$python" - "$manifest" "$extension" "$root/backend" <<'PY'
from pathlib import Path
import json
import sys
sys.path.insert(0, sys.argv[3])
from app.local_file_extension.crx import verify_crx
manifest = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
folder = Path(sys.argv[2])
expected = (manifest["version"], (folder / "extension.zip").read_bytes())
if verify_crx((folder / "TeamAgent.LocalFiles.crx").read_bytes(), manifest["key"]) != expected:
    raise SystemExit("Extension ID, version or ZIP mismatch.")
PY

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
printf '%s\n' '#define MINIZ_EXPORT' > miniz_export.h
cp "$extension/extension.zip" "$manifest" "$templates/word.docx" "$templates/excel.xlsx" "$templates/slides.pptx" .
cat > client.rc <<'RC'
1 RCDATA "extension.zip"
2 RCDATA "word.docx"
3 RCDATA "excel.xlsx"
4 RCDATA "slides.pptx"
5 RCDATA "manifest.json"
6 RCDATA "THIRD-PARTY-NOTICES.txt"
RC
cp "$src/THIRD-PARTY-NOTICES.txt" .
"$res" --preprocessor "$cc" --preprocessor-arg=-E --preprocessor-arg=-xc-header --preprocessor-arg=-DRC_INVOKED -i client.rc -O coff -o client.res
for part in miniz miniz_tdef miniz_tinfl miniz_zip; do
    "$cc" -O2 -DNDEBUG -I"$work" -c "$deps/$part.c" -o "$part.o"
done
"$cpp" -std=c++17 -O2 -DNDEBUG -D_WIN32_WINNT=0x0601 -DWINVER=0x0601 -I"$deps" -I"$work" \
    -municode -mwindows -static -static-libgcc -static-libstdc++ -Wl,--major-subsystem-version,6,--minor-subsystem-version,1 \
    "$src/"*.cpp "$deps/pugixml.cpp" "$work/"*.o "$work/client.res" -lbcrypt -lole32 -lshell32 -lgdi32 -s \
    -o "$output/TeamAgent.LocalFiles.exe"
cp -- "$extension/TeamAgent.LocalFiles.crx" "$output/TeamAgent.LocalFiles.crx"
"$python" - "$output" "$version" <<'PY'
from pathlib import Path
import sys
from zipfile import ZIP_DEFLATED, ZipFile
output = Path(sys.argv[1])
with ZipFile(output / f"TeamAgent.LocalFiles-{sys.argv[2]}.zip", "w", ZIP_DEFLATED) as archive:
    for name in ("TeamAgent.LocalFiles.exe", "TeamAgent.LocalFiles.crx"):
        archive.write(output / name, name)
PY
