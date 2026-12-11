import React, { useEffect, useRef, useState } from 'react';
import { Popover } from '@mui/material';
import { Add, Close, MusicNote, Pause, PlayArrow, SkipNext, SmartToy } from '@mui/icons-material';
import {
  changeRoomVolume, musicCommand, useRoomMusic,
} from '../../../entities/voice-call/api/roomMusic';
import './RoomMusic.css';

const WAVEFORM_BARS = 32;

export function RoomMusicBackdrop() {
  const state = useRoomMusic(store => store.state);
  const trackId = state?.queue[0]?.id;
  const playing = Boolean(state?.playing);
  const bars = useRef(null);

  useEffect(() => {
    const node = bars.current;
    const events = window.__TAURI__?.event;
    if (!node || !events || !playing || !trackId || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let active = true;
    let resetTimer;
    const reset = () => {
      for (const bar of node.children) bar.style.removeProperty('--amplitude');
    };
    const listener = events.listen('room-music-waveform', ({ payload }) => {
      if (!active || payload?.trackId !== trackId || !Array.isArray(payload.levels)) return;
      for (const [index, bar] of Array.from(node.children).entries()) {
        const rms = Math.min(1, Math.max(0, Number(payload.levels[index]) || 0));
        bar.style.setProperty('--amplitude', String(Math.min(1, Math.sqrt(rms) * 1.4)));
      }
      clearTimeout(resetTimer);
      resetTimer = setTimeout(reset, 320);
    });
    listener.catch(() => {});
    return () => {
      active = false;
      clearTimeout(resetTimer);
      reset();
      listener.then(unlisten => unlisten()).catch(() => {});
    };
  }, [playing, trackId]);

  return (
    <div className="room-dj-backdrop" aria-hidden="true">
      <div className="room-dj-wave" ref={bars}>
        {Array.from({ length: WAVEFORM_BARS }, (_, index) => <span key={index} />)}
      </div>
    </div>
  );
}

function Track({ track, children }) {
  const seconds = track.durationSeconds;
  return (
    <div className="room-music-row">
      <div>
        <strong title={track.title}>{track.title}</strong>
        <small>{track.artist} · {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
          {track.addedBy && ' · от ' + track.addedBy}</small>
      </div>
      {children}
    </div>
  );
}

function Search() {
  const [results, setResults] = useState([]);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  async function search(event) {
    event.preventDefault();
    const query = event.currentTarget.elements.query.value.trim();
    if (busy || query.length < 2) return;
    setBusy(true);
    setResults([]);
    setStatus('Ищем…');
    try {
      const page = await window.__TAURI__.core.invoke('music_search', { query });
      const tracks = page.tracks.filter(t => t.durationSeconds > 0 && t.durationSeconds <= 21600);
      setResults(tracks.slice(0, 15));
      setStatus(tracks.length ? '' : 'Треки не найдены');
    } catch {
      setStatus('Поиск недоступен. Попробуйте ещё раз.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <form onSubmit={search}>
        <input name="query" type="search" placeholder="Трек или исполнитель" aria-label="Поиск музыки"
          minLength={2} maxLength={150} required onChange={() => { setResults([]); setStatus(''); }} />
        <button disabled={busy}>Найти</button>
      </form>
      {status && <small role="status">{status}</small>}
      <div className="room-music-results">
        {results.map(track => (
          <Track key={track.videoId} track={track}>
            <button title="Добавить в очередь" onClick={() => musicCommand('add', { track })}><Add /></button>
          </Track>
        ))}
      </div>
    </>
  );
}

export default function RoomMusic({ tile = false }) {
  const [anchor, setAnchor] = useState(null);
  const { state, volume, joining, error, playbackError } = useRoomMusic();
  const [current, ...upcoming] = state?.queue || [];
  return (
    <>
      <button type="button" className={tile ? 'room-music-tile-button' : 'member-list-toggle' + (state ? ' active' : '')}
        title="Музыкальный бот Whithin" aria-expanded={!!anchor} onClick={e => setAnchor(e.currentTarget)}>
        {tile ? <>
          <span className="room-music-record" aria-hidden="true"><MusicNote /></span>
          <span className="room-music-tile-info">
            <small>Whithin DJ</small>
            <strong>{current?.title || 'Очередь пуста'}</strong>
            {current && <small>{state.playing ? current.artist || 'Сейчас играет' : 'На паузе'}</small>}
          </span>
        </> : <MusicNote fontSize="small" />}
      </button>
      <Popover open={!!anchor} anchorEl={anchor} onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}>
        <section className="room-music" aria-label="Музыка канала">
          <div className="room-music-row">
            <SmartToy /><strong>Whithin DJ</strong>
            <button title="Закрыть" onClick={() => setAnchor(null)}><Close /></button>
          </div>
          {error && <small role="alert">{error}</small>}
          {playbackError && <small role="alert">{playbackError}</small>}
          {!state ? (
            <button disabled={joining} onClick={() => musicCommand('join')}>
              {joining ? 'Включаем…' : 'Включить бота для всех'}
            </button>
          ) : (
            <>
              {current ? (
                <>
                  <small>{state.playing ? 'Сейчас играет' : 'Пауза'}</small>
                  <Track track={current} />
                  <div className="room-music-controls">
                    <button onClick={() => musicCommand(state.playing ? 'pause' : 'play', { id: current.id })}>
                      {state.playing ? <Pause /> : <PlayArrow />}
                      {state.playing ? 'Пауза' : 'Продолжить'}
                    </button>
                    <button onClick={() => musicCommand('skip', { id: current.id })}>
                      <SkipNext /> Пропустить
                    </button>
                  </div>
                </>
              ) : <small>Добавьте трек в общую очередь.</small>}
              {window.__TAURI__?.event ? <>
              <label>Моя громкость
                <input type="range" min="0" max="100" value={Math.round(volume * 100)}
                  onChange={event => changeRoomVolume(Number(event.target.value) / 100)} />
                {Math.round(volume * 100)}%
              </label>
              <Search />
              </> : <small>Поиск и воспроизведение доступны в Whithin Desktop (Tauri).</small>}
              <strong>Далее · {upcoming.length}</strong>
              <div className="room-music-results">
                {upcoming.map(track => (
                  <Track key={track.id} track={track}>
                    {track.mine &&
                      <button title="Убрать из очереди" onClick={() => musicCommand('remove', { id: track.id })}><Close /></button>
                    }
                  </Track>
                ))}
              </div>
              <button onClick={() => musicCommand('stop')}>Выключить бота для всех</button>
            </>
          )}
        </section>
      </Popover>
    </>
  );
}
