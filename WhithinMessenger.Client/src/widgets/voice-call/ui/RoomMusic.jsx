import React, { useState } from 'react';
import { Popover } from '@mui/material';
import { Add, Close, MusicNote, Pause, PlayArrow, SkipNext, SmartToy } from '@mui/icons-material';
import { voiceCallApi } from '../../../entities/voice-call/api/voiceCallApi';
import { useCallStore } from '../../../shared/lib/stores/callStore';
import {
  changeRoomVolume, joinRoomMusic, leaveRoomMusic, musicCommand, useRoomMusic,
} from '../../../entities/voice-call/api/roomMusic';
import './RoomMusic.css';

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

export default function RoomMusic() {
  const [anchor, setAnchor] = useState(null);
  const { state, volume, joining, error, playbackError } = useRoomMusic();
  const [current, ...upcoming] = state?.queue || [];
  return (
    <>
      <button type="button" className={'member-list-toggle' + (state ? ' active' : '')}
        title="Музыкальный бот Whithin" aria-expanded={!!anchor} onClick={e => setAnchor(e.currentTarget)}>
        <MusicNote fontSize="small" />
      </button>
      <Popover open={!!anchor} anchorEl={anchor} onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}>
        <section className="room-music" aria-label="Музыка канала">
          <div className="room-music-row">
            <SmartToy /><strong>Whithin DJ</strong>
            {state && <small>Слушают · {state.listeners}</small>}
            <button title="Закрыть" onClick={() => setAnchor(null)}><Close /></button>
          </div>
          {error && <small role="alert">{error}</small>}
          {playbackError && <small role="alert">{playbackError}</small>}
          {!state ? (
            <button disabled={joining} onClick={() => joinRoomMusic(voiceCallApi, useCallStore)}>
              {joining ? 'Подключение…' : 'Слушать вместе с ботом'}
            </button>
          ) : (
            <>
              {current ? (
                <>
                  <small>{state.playing ? 'Сейчас играет' : 'Пауза'} · Решает большинство слушателей</small>
                  <Track track={current} />
                  <div className="room-music-votes">
                    <button aria-pressed={state.votedToggle}
                      onClick={() => musicCommand(state.playing ? 'pause' : 'play', { id: current.id, vote: !state.votedToggle })}>
                      {state.playing ? <Pause /> : <PlayArrow />}
                      {state.playing ? 'Пауза' : 'Играть'} {state.toggleVotes}/{state.majority}
                    </button>
                    <button aria-pressed={state.votedSkip}
                      onClick={() => musicCommand('skip', { id: current.id, vote: !state.votedSkip })}>
                      <SkipNext /> Пропуск {state.skipVotes}/{state.majority}
                    </button>
                  </div>
                </>
              ) : <small>Добавьте трек. Бот включит его для всех слушателей.</small>}
              <label>Моя громкость
                <input type="range" min="0" max="100" value={Math.round(volume * 100)}
                  onChange={event => changeRoomVolume(Number(event.target.value) / 100)} />
                {Math.round(volume * 100)}%
              </label>
              <Search />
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
              <button onClick={leaveRoomMusic}>Перестать слушать</button>
            </>
          )}
        </section>
      </Popover>
    </>
  );
}
