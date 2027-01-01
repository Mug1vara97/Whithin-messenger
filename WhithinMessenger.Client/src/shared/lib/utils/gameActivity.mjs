export function resolveActivity(detected, previous, now = Date.now()) {
  if (!detected) return null;
  const launch = detected.startedAtMs;
  const native = detected.kind === 'game' && Number.isSafeInteger(launch)
    && launch > 0 && launch <= now && now - launch <= 30 * 86400000;
  const same = previous?.name === detected.name && previous.kind === detected.kind;
  const startedAt = native ? new Date(launch).toISOString()
    : same ? previous.startedAt : new Date(now).toISOString();
  return { ...detected, startedAt };
}

export function elapsedTime(startedAt, now = Date.now()) {
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return null;
  const seconds = Math.max(0, Math.floor((now - start) / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':');
}
