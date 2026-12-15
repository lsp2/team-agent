#!/usr/bin/env bash
set -euo pipefail
if [[ $# -ne 1 ]]; then
    printf '%s\n' "Usage: $0 <dependency output directory>" >&2
    exit 2
fi
root=$(cd -- "$(dirname -- "$0")/.." && pwd)
mkdir -p -- "$1"
cd -- "$1"
for file in miniz.c miniz.h miniz_common.h miniz_tdef.c miniz_tdef.h miniz_tinfl.c miniz_tinfl.h miniz_zip.c miniz_zip.h; do
    curl -fLSs --retry 2 "https://raw.githubusercontent.com/richgel999/miniz/3.0.2/$file" -o "$file"
done
for file in pugixml.cpp pugixml.hpp pugiconfig.hpp; do
    curl -fLSs --retry 2 "https://raw.githubusercontent.com/zeux/pugixml/v1.15/src/$file" -o "$file"
done
curl -fLSs --retry 2 "https://raw.githubusercontent.com/nlohmann/json/v3.12.0/single_include/nlohmann/json.hpp" -o json.hpp
sha256sum --check "$root/native/local-file-processor/deps.sha256"
