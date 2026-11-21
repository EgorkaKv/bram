#!/usr/bin/env bash
# Обновить стабильный Bram автора до текущего master (docs/dev-setup.md):
# ~/.bram-app (git worktree) → bun install → сборка UI → перезапуск демона на ПК → демон на VM.
#   release-local.sh           — всё
#   release-local.sh --no-vm   — без VM
# Перезапуск демонов обрывает живые сессии автора — запускать, когда автор согласен.
set -euo pipefail
repo=$(git rev-parse --show-toplevel)
app="$HOME/.bram-app"
export PATH="$HOME/.bun/bin:$PATH"

[ -d "$app" ] || git -C "$repo" worktree add -q --detach "$app" master
git -C "$app" checkout -q --detach master
cd "$app"
bun install >/dev/null
bun run build:ui >/dev/null
echo "ПК: $(git log -1 --format='%h %s')"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(cygpath -w "$app/scripts/bram.ps1")" -Restart -NoWindow

[ "${1:-}" = "--no-vm" ] || bash "$app/scripts/deploy-vm.sh" stable "$app"
