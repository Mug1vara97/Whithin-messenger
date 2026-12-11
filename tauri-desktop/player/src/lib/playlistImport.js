import { invoke } from './tauri';

const normalize = (value) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function youtubeId(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return null;
    const id = url.hostname === 'youtu.be' ? url.pathname.slice(1)
      : ['youtube.com', 'www.youtube.com', 'music.youtube.com'].includes(url.hostname) && url.pathname === '/watch'
        ? url.searchParams.get('v') : null;
    return /^[\w-]{11}$/.test(id ?? '') ? id : null;
  } catch {
    return null;
  }
}

function csvRows(text, separator) {
  const rows = [];
  let row = [];
  let value = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (c === separator || c === '\n')) {
      row.push(value.trim());
      value = '';
      if (c === '\n') { rows.push(row); row = []; }
    } else value += c;
  }
  if (quoted) throw new Error('В CSV есть незакрытая кавычка.');
  if (row.length || value) rows.push([...row, value.trim()]);
  return rows;
}

async function* findCandidates(title, artist, album, signal) {
  const wantedTitle = normalize(title);
  const wantedArtist = normalize(artist);
  const queries = album ? [`${artist} ${title} ${album}`, `${artist} ${title}`] : [`${artist} ${title}`];
  const seen = new Set();
  for (const query of queries) {
    signal?.throwIfAborted();
    let page = await invoke('music_search', { query });
    for (let index = 0; index < 3; index++) {
      for (const track of page.tracks) {
        if (!track.videoId || seen.has(track.videoId) ||
            normalize(track.title ?? '') !== wantedTitle || normalize(track.artist ?? '') !== wantedArtist) continue;
        seen.add(track.videoId);
        yield track;
      }
      if (!page.hasMore || index === 2) break;
      signal?.throwIfAborted();
      page = await invoke('music_search_more', { searchId: page.searchId });
    }
  }
}

export async function importCsv(file, { signal, onProgress } = {}) {
  if (file.size > 1024 * 1024) throw new Error('CSV должен быть меньше 1 МБ.');
  const text = (await file.text()).replace(/\r\n?/g, '\n');
  const firstLine = text.split('\n', 1)[0].replace(/"(?:[^"]|"")*"/g, '');
  const separator = [',', ';', '\t'].reduce((best, char) =>
    firstLine.split(char).length > firstLine.split(best).length ? char : best);
  const [headers, ...rows] = csvRows(text, separator);
  const columns = headers?.map(normalize) ?? [];
  const find = (...names) => columns.findIndex((column) => names.includes(column));
  const titleIndex = find('title', 'track', 'track name', 'track title', 'name', 'название', 'трек');
  const artistIndex = find('artist', 'artist name', 'artist names', 'artists', 'исполнитель', 'исполнители');
  const youtubeIndex = find('youtube url', 'youtube music url');
  const albumIndex = find('album', 'album name', 'album title', 'альбом');
  if (titleIndex < 0 || artistIndex < 0) throw new Error('Нужны столбцы «Название» и «Исполнитель» (Title и Artist).');
  const entries = rows.filter((row) => row.some(Boolean));
  if (!entries.length) throw new Error('В файле нет треков.');
  const matched = new Map();
  const resolved = new Set();
  const issues = [];
  let duplicates = 0;
  let processed = 0;
  onProgress?.({ processed, total: entries.length });

  for (const row of entries) {
    if (signal?.aborted) break;
    const title = row[titleIndex];
    const artist = row[artistIndex];
    const album = row[albumIndex] ?? '';
    const videoId = youtubeId(row[youtubeIndex]);
    const key = JSON.stringify([normalize(title ?? ''), normalize(artist ?? ''), normalize(album), videoId]);
    let reason = 'Не найдено';
    try {
      if (!title || !artist) {
        reason = 'Нет названия или исполнителя';
      } else if (resolved.has(key)) {
        duplicates++;
        reason = '';
      } else {
        const direct = videoId ? [{ videoId, title, artist, durationSeconds: 0 }] : [];
        async function* candidates() {
          yield* direct;
          yield* findCandidates(title, artist, album, signal);
        }
        let checked = 0;
        for await (const track of candidates()) {
          signal?.throwIfAborted();
          reason = 'Аудио недоступно';
          if (matched.has(track.videoId) || await invoke('music_probe_track', { trackId: track.videoId })) {
            if (matched.has(track.videoId)) duplicates++;
            else matched.set(track.videoId, track);
            resolved.add(key);
            reason = '';
            break;
          }
          if (++checked === 8) break;
        }
      }
    } catch {
      if (signal?.aborted) break;
      reason = 'Ошибка обращения к каталогу';
    }
    if (reason) issues.push({ title, artist, reason });
    onProgress?.({ processed: ++processed, total: entries.length });
  }
  return { tracks: [...matched.values()], duplicates, issues, cancelled: Boolean(signal?.aborted) };
}
