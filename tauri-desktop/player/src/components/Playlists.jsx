import { useEffect, useRef, useState } from 'react';
import { useNav } from '../store/nav';
import { usePlayer } from '../store/player';
import { usePlaylists } from '../store/playlists';
import { Cover } from './Cover';
import { Icon } from './Icon';
import { TrackTable } from './TrackTable';
import { importCsv } from '../lib/playlistImport';
import { invoke } from '../lib/tauri';
import { libraryIdFor, useLibrary } from '../store/library';

function PlaylistCover({ list }) {
  const covers = [...new Map(list.tracks.filter((track) => track.thumbnailUrl)
    .map((track) => [track.thumbnailUrl, track])).values()].slice(0, 4);
  return (
    <div className={covers.length === 4 ? 'playlist-art playlist-art--grid' : 'playlist-art'} aria-hidden="true">
      {(covers.length === 4 ? covers : [covers[0]]).map((track) => (
        <Cover key={track?.thumbnailUrl ?? 'empty'} track={track} />
      ))}
    </div>
  );
}

export function PlaylistShelf() {
  const { lists, create, error } = usePlaylists();
  const [name, setName] = useState('');
  const createDialog = useRef(null);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState('');
  const [progress, setProgress] = useState(null);
  const [issues, setIssues] = useState([]);
  const operation = useRef(null);
  useEffect(() => () => operation.current?.abort(), []);

  const importFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setImporting(true);
    setProgress(null);
    setIssues([]);
    setMessage('');
    try {
      const { tracks, duplicates, issues, cancelled } = await importCsv(file, {
        signal: controller.signal, onProgress: setProgress,
      });
      const library = useLibrary.getState();
      const fresh = tracks.filter((track) => !libraryIdFor(library, track));
      if (fresh.length) library.apply(await invoke('music_library_import', { tracks: fresh }));
      setIssues(issues);
      setMessage([
        cancelled ? 'Поиск остановлен.' : 'Импорт завершён.',
        `Добавлено в «Мою музыку»: ${fresh.length}.`,
        `Пропущено дублей: ${tracks.length - fresh.length + duplicates}.`,
        `Не добавлено: ${issues.length}.`,
      ].join(' '));
    } catch (error) {
      setMessage(error?.message ?? String(error));
    } finally {
      operation.current = null;
      setImporting(false);
    }
  };
  return (
    <section className="playlist-section">
      <div className="playlist-shelf-toolbar">
        <h2>Плейлисты</h2>
        <div className="playlist-actions">
          <button type="button" className="pill-btn pill-btn--ghost" onClick={() => createDialog.current.showModal()}
            aria-haspopup="dialog">
            <Icon name="plus" size={16} /> Создать
          </button>
          <label className="pill-btn pill-btn--ghost playlist-import">
            {importing ? 'Импорт музыки…' : 'Импорт CSV'}
            <input type="file" aria-label="Импорт музыки из CSV" accept=".csv,.tsv,text/csv,text/tab-separated-values"
              disabled={importing} onChange={importFile} />
          </label>
          {importing && <button className="pill-btn pill-btn--ghost" onClick={() => operation.current?.abort()}>
            Остановить поиск
          </button>}
        </div>
      </div>
      <dialog ref={createDialog} className="playlist-create-dialog" aria-labelledby="playlist-create-title"
        onClose={() => setName('')}
        onClick={(event) => {
          if (event.target === event.currentTarget) createDialog.current.close();
        }}>
        <form onSubmit={(event) => {
          event.preventDefault();
          if (create(name)) createDialog.current.close();
        }}>
          <header>
            <h2 id="playlist-create-title">Новый плейлист</h2>
            <button type="button" className="icon-btn" aria-label="Закрыть"
              onClick={() => createDialog.current.close()}><Icon name="close" /></button>
          </header>
          <label>
            Название
            <input placeholder="Например, для дороги" autoFocus maxLength={60}
              value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          {error && <p role="alert">{error}</p>}
          <footer>
            <button type="button" className="pill-btn pill-btn--ghost"
              onClick={() => createDialog.current.close()}>Отмена</button>
            <button className="pill-btn" disabled={!name.trim()}>Создать</button>
          </footer>
        </form>
      </dialog>
      {importing && progress && <div role="status">
        <progress value={progress.processed} max={progress.total} /> {progress.processed} / {progress.total}
      </div>}
      {message && <p role="status">{message}</p>}
      {issues.length > 0 && <details>
        <summary>Треки, которые не удалось добавить</summary>
        <ul>{issues.map(({ title, artist, reason }, index) => (
          <li key={index}>{[artist, title].filter(Boolean).join(' — ') || 'Пустая строка'} · {reason}</li>
        ))}</ul>
      </details>}
      {lists.length ? (
        <div className="playlist-grid">
          {lists.map((list) => (
            <button type="button" className="playlist-card" key={list.id}
              onClick={() => useNav.getState().open('playlist', list.id)}>
              <PlaylistCover list={list} />
              <strong title={list.title}>{list.title}</strong>
            </button>
          ))}
        </div>
      ) : <p>Создайте плейлист, чтобы собрать любимые треки.</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function PlaylistView({ id }) {
  const { lists, rename, remove, removeTrack, addTrack, error } = usePlaylists();
  const list = lists.find((item) => item.id === id);
  const [name, setName] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [addQuery, setAddQuery] = useState('');
  const libraryTracks = useLibrary((s) => s.tracks);
  const localTracks = useLibrary((s) => s.localTracks);

  const playList = usePlayer((s) => s.playList);
  const shuffleList = usePlayer((s) => s.shuffleList);
  const togglePlay = usePlayer((s) => s.togglePlay);
  const source = 'playlist:' + id;
  const isActive = usePlayer((s) => s.source === source);
  const playing = usePlayer((s) => s.playing);
  if (!list) return <p className="view__body">Плейлист удалён.</p>;

  const filter = (track, value) =>
    `${track.title} ${track.artist}`.toLowerCase().includes(value.trim().toLowerCase());
  const shown = list.tracks.filter((track) => filter(track, query));
  const ids = new Set(list.tracks.map((track) => track.videoId));
  const choices = adding ? [...new Map([...libraryTracks, ...localTracks].map((track) => [track.videoId, track])).values()]
    .filter((track) => !ids.has(track.videoId) && filter(track, addQuery)) : [];

  return (
    <div className="view">
      <div className="view__body playlist-section">
        <header className="playlist-hero">
          <PlaylistCover list={list} />
          <div>
            <span>Плейлист</span>
            <h1>{list.title}</h1>
            <span>Треков: {list.tracks.length}</span>
          </div>
        </header>
        <div className="playlist-actions">
          <button type="button" className="playlist-play" disabled={!list.tracks.length}
            aria-label={isActive && playing ? 'Пауза' : 'Воспроизвести'}
            onClick={() => isActive ? togglePlay() : playList(list.tracks, 0, { source })}>
            <Icon name={isActive && playing ? 'pause' : 'play'} size={28} />
          </button>
          <button className="pill-btn pill-btn--ghost" disabled={list.tracks.length < 2}
            onClick={() => shuffleList(list.tracks, source)}>
            <Icon name="shuffle" size={18} /> Перемешать
          </button>
          <button className="pill-btn pill-btn--ghost" onClick={() => setAdding(!adding)}>{adding ? "Закрыть подбор" : "Добавить треки"}</button>
          <button className="pill-btn pill-btn--ghost" onClick={() => setName(list.title)}>Переименовать</button>
          <button className="pill-btn pill-btn--ghost" onClick={() => setConfirmDelete(true)}>Удалить…</button>
        </div>
        {name !== null && (
          <form className="playlist-actions" onSubmit={(event) => {
            event.preventDefault();
            if (rename(id, name)) setName(null);
          }}>
            <input aria-label="Новое название" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
            <button className="pill-btn pill-btn--ghost" disabled={!name.trim() || name.trim() === list.title}>Сохранить</button>
            <button type="button" className="pill-btn pill-btn--ghost" onClick={() => setName(null)}>Отмена</button>
          </form>
        )}
        {confirmDelete && (
          <div className="playlist-actions">
            <span>Удалить «{list.title}»?</span>
            <button className="pill-btn pill-btn--ghost" onClick={() => { if (remove(id)) useNav.getState().back(); }}>Удалить</button>
            <button className="pill-btn pill-btn--ghost" onClick={() => setConfirmDelete(false)}>Отмена</button>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        {adding && <section className="playlist-add">
          <input type="search" aria-label="Поиск в моей музыке" placeholder="Поиск в моей музыке"
            value={addQuery} onChange={(event) => setAddQuery(event.target.value)} />
          {choices.length ? <ul>
            {choices.slice(0, 40).map((track) => (
              <li key={track.videoId}>
                <Cover track={track} size={36} />
                <span>{track.title} · {track.artist}</span>
                <button className="pill-btn pill-btn--ghost" onClick={() => addTrack(id, track)}>Добавить</button>
              </li>
            ))}
          </ul> : <p>Подходящих треков в «Моей музыке» нет.</p>}
        </section>}
        {list.tracks.length > 0 && <div className="playlist-actions">
          <input type="search" aria-label="Поиск по плейлисту" placeholder="Поиск по плейлисту"
            value={query} onChange={(event) => setQuery(event.target.value)} />
        </div>}
        {shown.length ? <TrackTable tracks={shown} source={source} onRemove={(track) => removeTrack(id, track)} />
          : <p>{list.tracks.length ? 'Треки не найдены.' : 'Добавьте треки из поиска или «Моей музыки».'}</p>}
      </div>
    </div>
  );
}
