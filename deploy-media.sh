#!/usr/bin/env bash
set -euo pipefail
stage=$1
cd /home/whithin-messenger
umask 077
backup=$(mktemp -d /home/whithin-media-backup.XXXXXXXX)
echo "Backup: $backup"
while IFS= read -r f; do
  case "$f" in WhithinMessenger.Client/src/*|WhithinMessenger.Backend/src/*) ;; *) exit 2;; esac
  [[ "$f" != *..* && -f "$stage/$f" ]]
  if [[ -f "$f" ]]; then cp --parents -- "$f" "$backup"; else echo "$f" >> "$backup/new-files"; fi
done < "$stage/media-files.txt"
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
  done < "$stage/media-files.txt"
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
done < "$stage/media-files.txt"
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
trap - ERR
echo "Client and API live. Sessions require authentication."
