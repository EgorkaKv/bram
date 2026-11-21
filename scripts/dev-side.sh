#!/usr/bin/env bash
# Экземпляр для разработки рядом со стабильным Bram автора (docs/dev-setup.md):
# демон 127.0.0.1:4417, UI http://localhost:5174, данные ~/.bram-dev, VM — тестовый демон :4318.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
export PATH="$HOME/.bun/bin:$PATH"
export BRAM_PORT=4417 BRAM_UI_PORT=5174 BRAM_HOME="$HOME/.bram-dev"
mkdir -p "$BRAM_HOME"
[ -f "$BRAM_HOME/hosts.json" ] || echo '[{ "name": "VM-dev", "ssh": "hetzner", "port": 4318, "policy": "full" }]' > "$BRAM_HOME/hosts.json"
exec bun run dev
