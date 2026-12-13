#!/bin/sh
set -eu
cd "$(dirname "$0")"
out=${1:?Supply a new absolute output directory}
case "$out" in /*) ;; *) echo "Use an absolute path" >&2; exit 1 ;; esac
mkdir "$out"
mkdir -p "$out/.github/workflows" "$out/screenshots"
cp screenshots/*.png "$out/screenshots/"
cp .github/workflows/verify.yaml "$out/.github/workflows/"
cp .gitignore .dockerignore Dockerfile compose.yaml LICENSE AGENTS.md CLAUDE.md README.md VERIFICATION.md package.json package-lock.json server.mjs export.sh "$out/"
mkdir -p "$out/lib" "$out/test" "$out/tools" "$out/vendor/readium" "$out/web" "$out/vendor/grimmory" "$out/vendor/club"
cp tools/build-reader.mjs "$out/tools/"
cp vendor/readium/* "$out/vendor/readium/"
cp lib/*.mjs "$out/lib/"
cp web/enve-library.svg web/index.html web/style.css web/app.js web/shelves.js web/smart-shelves.js web/smart-shelves.css web/reader.js web/reader-anchors.js web/reader-marks.js web/reader-marks.css "$out/web/"
cp test/*.mjs "$out/test/"
cp vendor/club/http.mjs vendor/club/LICENSE vendor/club/NOTICE.md vendor/club/THIRD_PARTY_NOTICES.md "$out/vendor/club/"
cp vendor/grimmory/NOTICE vendor/grimmory/LICENSE vendor/grimmory/ENVE-MODIFICATIONS.md "$out/vendor/grimmory/"
source_dir=vendor/grimmory/backend
mkdir "$out/vendor/grimmory/backend"
(
  cd "$source_dir"
  cp -R .gitattributes .gitignore .sdkmanrc gradle gradlew gradlew.bat settings.gradle.kts build.gradle.kts gradle.lockfile src scripts DEVELOPMENT.md Justfile "$out/vendor/grimmory/backend/"
)
find "$out" -name .DS_Store -delete
cd "$out"
node --test test/*.test.mjs
