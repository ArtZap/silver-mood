#!/usr/bin/env bash
# Собирает function.zip для загрузки в Yandex Cloud Functions.
set -euo pipefail
cd "$(dirname "$0")/../function"
rm -f ../function.zip
zip -qr ../function.zip index.js package.json src
echo "Готово: $(cd .. && pwd)/function.zip"
