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

function csvRows(text) {
  const rows = [];
  let row = [];
  let value = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (c === ',' || c === '\n')) {
      row.push(value.trim());
      value = '';
      if (c === '\n') { rows.push(row); row = []; }
    } else value += c;
  }
  if (quoted) throw new Error('В CSV есть незакрытая кавычка.');
  if (row.length || value) rows.push([...row, value.trim()]);
  return rows;
}

async function* findCandidates(title, artist, album) {
  const wantedTitle = normalize(title);
  const wantedArtist = normalize(artist);
  const queries = album ? [`${artist} ${title} ${album}`, `${artist} ${title}`] : [`${artist} ${title}`];
  const seen = new Set();
  for (const query of queries) {
    let page = await invoke('music_search', { query });
    for (let index = 0; index < 3; index++) {
      for (const track of page.tracks) {
        if (!track.videoId || seen.has(track.videoId) ||
            normalize(track.title ?? '') !== wantedTitle || normalize(track.artist ?? '') !== wantedArtist) continue;
        seen.add(track.videoId);
        yield track;
      }
      if (!page.hasMore || index === 2) break;
      page = await invoke('music_search_more', { searchId: page.searchId });
    }
  }
}

export async function importCsv(file) {
  if (file.size > 1024 * 1024) throw new Error('CSV должен быть меньше 1 МБ.');
  const [headers, ...rows] = csvRows(await file.text());
  const columns = headers?.map(normalize) ?? [];
  const titleIndex = columns.findIndex((column) => ['title', 'track name', 'track title', 'name'].includes(column));
  const artistIndex = columns.findIndex((column) => ['artist', 'artist name', 'artist names', 'artists'].includes(column));
  const youtubeIndex = columns.indexOf('youtube url');
  const albumIndex = columns.findIndex((column) => ['album', 'album name', 'album title'].includes(column));
  if (titleIndex < 0 || artistIndex < 0) throw new Error('Нужны столбцы Track Name и Artist Name(s) или Title и Artist.');
  const entries = rows.filter((row) => row.some(Boolean));
  if (entries.length > 200) throw new Error('За один раз можно импортировать до 200 треков.');
  const matched = new Map();
  let found = 0;
  let unavailable = 0;
  for (const row of entries) {
    const title = row[titleIndex];
    const artist = row[artistIndex];
    if (!title || !artist) continue;
    const link = row[youtubeIndex];
    let candidates;
    if (link) {
      const videoId = youtubeId(link);
      if (!videoId) continue;
      candidates = [{ videoId, title, artist, durationSeconds: 0 }];
    } else {
      candidates = findCandidates(title, artist, row[albumIndex]);
    }
    let checked = 0;
    let playable = false;
    for await (const track of candidates) {
      checked++;
      if (matched.has(track.videoId) || await invoke('music_probe_track', { trackId: track.videoId })) {
        matched.set(track.videoId, track);
        playable = true;
        break;
      }
      if (checked === 8) break;
    }
    if (checked) {
      found++;
      if (!playable) unavailable++;
    }
  }
  return { tracks: [...matched.values()], missing: entries.length - found, unavailable };
}
