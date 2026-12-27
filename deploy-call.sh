#!/usr/bin/env bash
set -euo pipefail
stage=$1
cd /home/whithin-messenger
umask 077
# Keep the deployed version of the voice UI and patch just its new entry points.
view=WhithinMessenger.Client/src/widgets/voice-call/ui/VoiceCallView.jsx
cp --parents "$view" server/src/server.js "$stage"
python3 - "$stage" <<'PY'
from pathlib import Path
import sys
root=Path(sys.argv[1])
p=root/'WhithinMessenger.Client/src/widgets/voice-call/ui/VoiceCallView.jsx'
s=p.read_text()
if 'import CallBrowser' not in s:
    before='        {serverId && (\n          <div className="header-actions">'
    assert s.count(before)==1
    s="import CallBrowser from '../../../shared/ui/CallBrowser';\n"+s.replace(before,'        {isInCall && isSameVoiceChannel(currentRoomId,channelId) && <CallBrowser key={channelId} room={channelId} />}\n'+before)
    p.write_text(s)
p=root/'server/src/server.js'
s=p.read_text()
if "require('./membership')" not in s:
    assert 'const rooms = new Map' in s
    p.write_text(s+"\nrequire('./membership')(rooms);\n")
PY
printf '%s\n' "$view" server/src/server.js >> "$stage/call-files.txt"
backup=$(mktemp -d /home/whithin-media-backup.XXXXXXXX)
echo "Backup: $backup"
while IFS= read -r f; do
  case "$f" in WhithinMessenger.Client/src/*|WhithinMessenger.Backend/src/*|server/src/server.js|server/src/membership.js) ;; *) exit 2;; esac
  [[ "$f" != *..* && -f "$stage/$f" ]]
  if [[ -f "$f" ]]; then cp --parents -- "$f" "$backup"; else echo "$f" >> "$backup/new-files"; fi
done < "$stage/call-files.txt"
for service in backend client voice-server; do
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
  done < "$stage/call-files.txt"
  while read -r id tag; do docker image tag "$id" "$tag"; done < "$backup/images"
  if [[ "$updated" == yes ]]; then
    docker compose up -d --no-deps --force-recreate backend client voice-server
    docker compose exec -T nginx nginx -s reload
  fi
  exit 1
}
trap rollback ERR
while IFS= read -r f; do
  install -D -m 644 "$stage/$f" "$f"
done < "$stage/call-files.txt"
# Reuse the installed voice runtime and dependencies without reinstalling its obsolete build toolchain.
voice_id=$(docker compose ps -q voice-server)
voice_tag=$(docker inspect --format '{{.Config.Image}}' "$voice_id")
docker image tag "$(docker inspect --format '{{.Image}}' "$voice_id")" whithin-voice-before-browser:local
mkdir -p "$stage/voice"
cp server/src/server.js server/src/membership.js "$stage/voice/"
printf '%s\n' 'FROM whithin-voice-before-browser:local' 'COPY server.js membership.js /app/src/' 'RUN node --check /app/src/server.js && node --check /app/src/membership.js' > "$stage/voice/Dockerfile"
docker build --pull=false -t "$voice_tag" "$stage/voice"
docker compose build backend client > "$backup/build.log" 2>&1 || {
  grep -Ei 'error CS|error during build|could not resolve|not exported|failed to solve' "$backup/build.log" | cut -c1-220 | tail -10 || true
  false
}
updated=yes
docker compose up -d --no-deps backend client voice-server
docker compose exec -T nginx nginx -s reload
ok=no
for n in $(seq 1 36); do
  status=$(curl --resolve whithin.ru:443:127.0.0.1 -s -o /dev/null -w "%{http_code}" https://whithin.ru/api/together/sessions || true)
  if [[ "$status" == 401 ]] && curl --resolve whithin.ru:443:127.0.0.1 -fsS https://whithin.ru/api/auth/status >/dev/null && curl --resolve whithin.ru:443:127.0.0.1 -fsS https://whithin.ru/ >/dev/null; then ok=yes; break; fi
  sleep 3
done
test "$ok" = yes
docker compose exec -T voice-server node -e "fetch('http://127.0.0.1:3099/00000000-0000-0000-0000-000000000000/00000000-0000-0000-0000-000000000000').then(r=>{ console.log('Non-participant',r.status); if(r.status!==403) process.exit(1) })"
docker compose -f /home/whithin-browser/compose.yaml exec -T call-gateway python -c "import socket;print('Backend and voice DNS OK' if all(socket.gethostbyname(h) for h in ('backend','voice-server')) else 'DNS failure')"
trap - ERR
echo "Client and API live. Sessions require authentication."
