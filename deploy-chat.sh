#!/usr/bin/env bash
set -euo pipefail
stage=$1
cd /home/whithin-messenger
umask 077
python3 - "$stage" <<'PY'
from pathlib import Path
import sys
stage=Path(sys.argv[1])
p=Path("WhithinMessenger.Client/src/widgets/chat-room/ui/ChatRoom.css")
css=p.read_text()
start=css.index(".message.message--outgoing {")
end=".message--outgoing .wh-react { grid-column: 1 / -1; }"
tail=css.index(end,start)+len(end)
(stage/p).write_text(css[:start].rstrip()+"\n"+css[tail:])
PY
backup=$(mktemp -d /home/whithin-media-backup.XXXXXXXX)
echo "Backup: $backup"
while IFS= read -r f; do
  case "$f" in WhithinMessenger.Client/src/*|WhithinMessenger.Backend/src/*|server/src/server.js|server/src/membership.js) ;; *) exit 2;; esac
  [[ "$f" != *..* && -f "$stage/$f" ]]
  if [[ -f "$f" ]]; then cp --parents -- "$f" "$backup"; else echo "$f" >> "$backup/new-files"; fi
done < "$stage/chat-files.txt"
for service in client; do
  cid=$(docker compose ps -q "$service")
  docker inspect --format '{{.Image}} {{.Config.Image}}' "$cid" >> "$backup/images"
done
updated=no
rollback(){
  trap - ERR
  set +e
  echo "Restoring previous build"
  while IFS= read -r f; do
    if [[ -f "$backup/$f" ]]; then cp -- "$backup/$f" "$f"; else rm -f -- "$f"; fi
  done < "$stage/chat-files.txt"
  while read -r id tag; do docker image tag "$id" "$tag"; done < "$backup/images"
  if [[ "$updated" == yes ]]; then
    docker compose up -d --no-deps --force-recreate client
    docker compose exec -T nginx nginx -s reload
  fi
  exit 1
}
trap rollback ERR
while IFS= read -r f; do
  install -D -m 644 "$stage/$f" "$f"
done < "$stage/chat-files.txt"
docker compose build client > "$backup/build.log" 2>&1 || {
  grep -Ei 'error CS|error during build|could not resolve|not exported|failed to solve' "$backup/build.log" | cut -c1-220 | tail -10 || true
  false
}
updated=yes
docker compose up -d --no-deps client
docker compose exec -T nginx nginx -s reload
ok=no
for n in $(seq 1 36); do
  status=$(curl --resolve whithin.ru:443:127.0.0.1 -s -o /dev/null -w "%{http_code}" https://whithin.ru/api/together/sessions || true)
  if [[ "$status" == 401 ]] && curl --resolve whithin.ru:443:127.0.0.1 -fsS https://whithin.ru/api/auth/status >/dev/null && curl --resolve whithin.ru:443:127.0.0.1 -fsS https://whithin.ru/ >/dev/null; then ok=yes; break; fi
  sleep 3
done
test "$ok" = yes
for route in user/presence activity/friends; do
  test "$(curl -sS -o /dev/null -w "%{http_code}" https://whithin.ru/api/$route)" = 401
done
curl -fsS https://whithin.ru/ > "$stage/home"
asset=$(grep -oE '/assets/index-[a-zA-Z0-9_-]+.js' "$stage/home" | head -1)
curl -fsS "https://whithin.ru$asset" > "$stage/client"
grep -q '/user/presence' "$stage/client"
grep -q 'schedule-trigger' "$stage/client"
grep -q 'joinedAt' "$stage/client"
if grep -q 'message--outgoing' "$stage/client"; then false; fi
echo "Chat client live $asset"
trap - ERR
