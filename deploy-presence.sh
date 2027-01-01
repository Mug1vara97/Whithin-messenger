#!/usr/bin/env bash
set -euo pipefail
stage=$1
cd /home/whithin-messenger
umask 077
python3 - "$stage" <<'PY'
from pathlib import Path
import sys
stage=Path(sys.argv[1])
for filename in (stage/'presence-files.txt').read_text().splitlines():
    p=Path(filename)
    if p.name not in ['callStore.js','ChannelItem.jsx','VoiceCallView.jsx','ChatRoom.css']: continue
    target=stage/p
    old=p.read_text()
    if p.name=='ChatRoom.css':
        marker='.message.message--outgoing {'
        if marker not in old: old+='\n'+marker+target.read_text().split(marker,1)[1]
    elif p.name=='callStore.js':
        for n,line in [(18,'state.currentCall?.joinedAt ?? '),(16,'')]:
            before='currentCall: {\n'+' '*n
            anchor=before+'channelId: normalizedRoomId'
            addition=before+'joinedAt: '+line+'new Date().toISOString(),\n'+' '*n+'channelId: normalizedRoomId'
            if addition not in old:
                assert old.count(anchor)==1,filename
                old=old.replace(anchor,addition)
    elif 'import VoiceDuration' not in old:
        old=next(line for line in target.read_text().splitlines() if line.startswith('import VoiceDuration'))+'\n'+old
        if p.name=='VoiceCallView.jsx':
            anchor='{currentCall?.channelName || channelName}</h2>'
            assert old.count(anchor)==1
            old=old.replace(anchor,'{currentCall?.channelName || channelName}<VoiceDuration channelId={channelId} /></h2>')
        else:
            anchor='{unreadCount > 0'
            assert old.count(anchor)==1
            old=old.replace(anchor,'{isVoiceChannel && <VoiceDuration channelId={channelId} />}\n            '+anchor)
    target.write_text(old)
PY
backup=$(mktemp -d /home/whithin-media-backup.XXXXXXXX)
echo "Backup: $backup"
while IFS= read -r f; do
  case "$f" in WhithinMessenger.Client/src/*|WhithinMessenger.Backend/src/*|server/src/server.js|server/src/membership.js) ;; *) exit 2;; esac
  [[ "$f" != *..* && -f "$stage/$f" ]]
  if [[ -f "$f" ]]; then cp --parents -- "$f" "$backup"; else echo "$f" >> "$backup/new-files"; fi
done < "$stage/presence-files.txt"
for service in backend client; do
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
  done < "$stage/presence-files.txt"
  while read -r id tag; do docker image tag "$id" "$tag"; done < "$backup/images"
  if [[ "$updated" == yes ]]; then
    docker compose up -d --no-deps --force-recreate backend client
    docker compose exec -T nginx nginx -s reload
  fi
  exit 1
}
trap rollback ERR
while IFS= read -r f; do
  install -D -m 644 "$stage/$f" "$f"
done < "$stage/presence-files.txt"
docker compose build backend client > "$backup/build.log" 2>&1 || {
  grep -Ei 'error CS|error during build|could not resolve|not exported|failed to solve' "$backup/build.log" | cut -c1-220 | tail -10 || true
  false
}
updated=yes
docker compose up -d --no-deps backend client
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
echo "Client and API live $asset"
trap - ERR
