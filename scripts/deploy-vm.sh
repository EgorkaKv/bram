#!/usr/bin/env bash
# Обновить демон Bram на VM (ssh-алиас hetzner): снимок рабочей копии, включая
# незакоммиченное, push по SSH в ~/.local/share/bram, bun install, перезапуск сервиса.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
tmp=$(mktemp); trap 'rm -f "$tmp"' EXIT
cp .git/index "$tmp"
GIT_INDEX_FILE="$tmp" git add -A
tree=$(GIT_INDEX_FILE="$tmp" git write-tree)
snap=$(git commit-tree "$tree" -p HEAD -m "deploy snapshot")
git push -q --force hetzner:.local/share/bram "$snap:refs/heads/deploy"
ssh hetzner 'cd ~/.local/share/bram && ~/.bun/bin/bun install --frozen-lockfile >/dev/null 2>&1 || ~/.bun/bin/bun install; systemctl --user restart bram 2>/dev/null || true; git log -1 --format=%h'
