import { useState } from 'react';
import { useNav } from '../store/nav';
import { usePlayer } from '../store/player';
import { usePlaylists } from '../store/playlists';
import { TrackTable } from './TrackTable';
import { importCsv } from '../lib/playlistImport';
import { invoke } from '../lib/tauri';
import { libraryIdFor, useLibrary } from '../store/library';

export function PlaylistShelf() {
  const { lists, create, error } = usePlaylists();
  const [name, setName] = useState('');
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState('');
  const importFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setImporting(true);
    setMessage('');
    try {
      const { tracks, missing, unavailable } = await importCsv(file);
      const library = useLibrary.getState();
      const fresh = tracks.filter((track) => !libraryIdFor(library, track));
      if (fresh.length) library.apply(await invoke('music_library_import', { tracks: fresh }));
      setMessage(`В «Мою музыку» добавлено: ${fresh.length}. Уже есть: ${tracks.length - fresh.length}. Не найдено: ${missing}. Аудио недоступно: ${unavailable}.`);
    } catch (error) {
      setMessage(error?.message ?? String(error));
    } finally {
      setImporting(false);
    }
  };
  return (
    <section className="playlist-section">
      <h2>Плейлисты</h2>
      <form className="playlist-actions" onSubmit={(event) => {
        event.preventDefault();
        if (create(name)) setName('');
      }}>
        <input aria-label="Название плейлиста" placeholder="Название плейлиста" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        <button className="pill-btn pill-btn--ghost" disabled={!name.trim()}>Создать</button>
      </form>
      <label>
        {importing ? 'Ищем треки в каталоге…' : 'Импорт из CSV'}
        <input type="file" accept=".csv,text/csv" disabled={importing} onChange={importFile} />
      </label>
      {message && <p role="status">{message}</p>}
      <div className="playlist-actions">
        {lists.map((list) => (
          <button key={list.id} className="pill-btn pill-btn--ghost" onClick={() => useNav.getState().open('playlist', list.id)}>
            {list.title} · {list.tracks.length}
          </button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function PlaylistView({ id }) {
  const { lists, rename, remove, removeTrack, error } = usePlaylists();
  const list = lists.find((item) => item.id === id);
  const [name, setName] = useState(list?.title ?? '');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const playList = usePlayer((s) => s.playList);
  if (!list) return <p className="view__body">Плейлист удалён.</p>;
  const source = `playlist:${id}`;
  return (
    <div className="view"><div className="view__body playlist-section">
      <h1>{list.title}</h1>
      <form className="playlist-actions" onSubmit={(event) => { event.preventDefault(); rename(id, name); }}>
        <input aria-label="Новое название" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        <button className="pill-btn pill-btn--ghost" disabled={!name.trim() || name.trim() === list.title}>Переименовать</button>
      </form>
      <div className="playlist-actions">
        <button className="pill-btn" disabled={!list.tracks.length} onClick={() => playList(list.tracks, 0, { source })}>Слушать</button>
        {confirmDelete ? <>
          <button className="pill-btn pill-btn--ghost" onClick={() => { if (remove(id)) useNav.getState().back(); }}>Удалить плейлист</button>
          <button className="pill-btn pill-btn--ghost" onClick={() => setConfirmDelete(false)}>Отмена</button>
        </> : <button className="pill-btn pill-btn--ghost" onClick={() => setConfirmDelete(true)}>Удалить…</button>}
      </div>
      {error && <p role="alert">{error}</p>}
      {list.tracks.length ? <TrackTable tracks={list.tracks} source={source} onRemove={(track) => removeTrack(id, track)} />
        : <p>Добавьте треки из поиска или «Моей музыки».</p>}
    </div></div>
  );
}
