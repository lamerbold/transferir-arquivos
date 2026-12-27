#!/bin/sh
# macOS e Linux. Uso: sh instalar.sh   (para remover: sh instalar.sh --remover)
if ! command -v node >/dev/null 2>&1; then
  echo "O Node.js 20 ou mais novo precisa estar instalado: https://nodejs.org"
  exit 1
fi
exec node "$(dirname "$0")/servidor/instalar.js" "$@"
