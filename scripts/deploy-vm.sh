#!/usr/bin/env bash
# Обновить демон Bram на VM (ssh-алиас hetzner). docs/dev-setup.md
#   deploy-vm.sh dev [папка]     — тестовый демон (порт 4318, ~/.bram-dev): снимок рабочей копии,
#                                 включая незакоммиченное. Сессии автора не трогает.
#   deploy-vm.sh stable [папка]  — демон автора (порт 4317, ~/.bram): HEAD папки (по умолчанию —
#                                 текущий репозиторий). Перезапуск обрывает живые сессии на VM.
set -euo pipefail
target=${1:-dev}
src=${2:-$(git rev-parse --show-toplevel)}
cd "$src"

case "$target" in
  dev) dir=bram-dev service=bram-dev port=4318 home='%h/.bram-dev' https=8443 ;;
  stable) dir=bram service=bram port=4317 home='%h/.bram' https=443 ;;
  *) echo "usage: deploy-vm.sh dev|stable [папка]" >&2; exit 2 ;;
esac

if [ "$target" = dev ]; then
  tmp=$(mktemp); trap 'rm -f "$tmp"' EXIT
  cp "$(git rev-parse --git-path index)" "$tmp"
  GIT_INDEX_FILE="$tmp" git add -A
  tree=$(GIT_INDEX_FILE="$tmp" git write-tree)
  rev=$(git commit-tree "$tree" -p HEAD -m "deploy snapshot")
else
  rev=$(git rev-parse HEAD)
fi

ssh hetzner "mkdir -p ~/.local/share/$dir && cd ~/.local/share/$dir && { [ -d .git ] || git init -q -b deploy; } && git config receive.denyCurrentBranch updateInstead"
git push -q --force "hetzner:.local/share/$dir" "$rev:refs/heads/deploy"

ssh hetzner bash -s <<EOF
set -e
cd ~/.local/share/$dir
~/.bun/bin/bun install >/dev/null
# UI для телефона: демон отдаёт apps/ui/dist сам (docs/design/mobile.md).
(cd apps/ui && ~/.bun/bin/bun run build >/dev/null)
# Публикация в tailnet, если Tailscale на VM есть и вошёл: https://<имя>[:8443] → демон.
public=
if name=\$(tailscale status --json 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))' 2>/dev/null) && [ -n "\$name" ]; then
  public=\$name; [ "$https" = 443 ] || public=\$name:$https
  tailscale serve --bg --https=$https http://127.0.0.1:$port >/dev/null
fi
mkdir -p ~/.config/systemd/user
cat > ~/.config/systemd/user/$service.service <<UNIT
[Unit]
Description=Bram daemon ($target, docs/design/hosts.md)
After=network-online.target

[Service]
WorkingDirectory=%h/.local/share/$dir
ExecStart=%h/.bun/bin/bun apps/daemon/src/index.ts
Restart=always
RestartSec=3
Environment=BRAM_PORT=$port
Environment=BRAM_HOME=$home
Environment=BRAM_PUBLIC_HOSTS=\$public
Environment=PATH=%h/.bun/bin:%h/.npm-global/bin:%h/.local/bin:/usr/local/bin:/usr/bin:/bin
Environment=ANDROID_HOME=%h/Android/Sdk

[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable -q $service
systemctl --user restart $service
sleep 2
echo "$target: \$(git log -1 --format=%h) \$(systemctl --user is-active $service)\${public:+ https://\$public/}"
EOF
