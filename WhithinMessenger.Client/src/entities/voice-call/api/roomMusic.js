import { create } from 'zustand';

const volumeKey = 'whithin.voice.musicVolume';
const saved = Number(localStorage.getItem(volumeKey) ?? 0.35);
export const useRoomMusic = create(() => ({
  state: null, error: '', playbackError: '', joining: false, volume: saved >= 0 && saved <= 1 ? saved : 0.35,
}));

let session;

function sendPlayer(value) {
  return window.__TAURI__.event.emitTo({ kind: 'Webview', label: 'music' },
    'music-remote', { action: 'roomSync', value });
}

function updatePlayer() {
  const active = session;
  const { state, volume } = useRoomMusic.getState();
  if (!active?.playerReady) return;
  const elapsed = state?.playing ? (performance.now() - state.received) / 1000 : 0;
  sendPlayer(state?.queue[0] ? {
    track: state.queue[0], position: state.position + elapsed,
    playing: state.playing, volume: active.muted ? 0 : volume,
  } : null).catch(() => {
    if (session === active) useRoomMusic.setState({ playbackError: 'Плеер недоступен' });
  });
}

async function preparePlayer(active) {
  if (!window.__TAURI__?.event || active.prepared) return;
  active.prepared = true;
  active.handlers = [
    window.__TAURI__.event.listen('room-player-ready', () => {
      if (session === active) updatePlayer();
    }),
    window.__TAURI__.event.listen('music-now', ({ payload }) => {
      const { state, playbackError } = useRoomMusic.getState();
      if (session !== active || !payload?.roomTrackId || payload.roomTrackId !== state?.queue[0]?.id) return;
      const message = payload.error || '';
      if (message !== playbackError) useRoomMusic.setState({ playbackError: message });
    }),
  ];
  try {
    await Promise.all(active.handlers);
    if (session !== active) return;
    await window.__TAURI__.core.invoke('music_prepare_window');
    if (session !== active) return;
    active.playerReady = true;
    updatePlayer();
  } catch {
    if (session === active) {
      useRoomMusic.setState({ playbackError: 'Не удалось открыть плеер. Обновите Whithin.' });
    }
  }
}

export function changeRoomVolume(volume) {
  localStorage.setItem(volumeKey, String(volume));
  useRoomMusic.setState({ volume });
  updatePlayer();
}

export function musicCommand(action, options = {}) {
  const active = session;
  if (!active?.socket.connected) return;
  if (action !== 'sync') useRoomMusic.setState({ error: '', joining: action === 'join' });
  active.socket.timeout(5000).emit('roomMusic', { action, roomId: active.roomId, ...options },
    (timeout, error) => {
      if (session !== active || (!timeout && !error) || action === 'sync') return;
      useRoomMusic.setState({ joining: false, error: error || 'Сервер музыки не ответил' });
    });
}

export function leaveRoomMusic() {
  if (!session) return;
  const active = session;
  session = null;
  clearInterval(active.timer);
  active.unsubscribe();
  for (const handler of active.handlers) handler.then(remove => remove()).catch(() => {});
  active.socket.off('roomMusicState', active.receive);
  if (active.playerReady) sendPlayer(null).catch(() => {});
  useRoomMusic.setState({ state: null, joining: false, error: '', playbackError: '' });
}

export function watchRoomMusic(socket, roomId, calls) {
  if (session?.socket === socket && session.roomId === roomId) return;
  leaveRoomMusic();
  const active = { socket, roomId, muted: calls.getState().isGlobalAudioMuted, handlers: [] };
  session = active;
  active.unsubscribe = calls.subscribe(({ isGlobalAudioMuted, isAudioEnabled }) => {
    const muted = isGlobalAudioMuted || !isAudioEnabled;
    if (active.muted === muted) return;
    active.muted = muted;
    updatePlayer();
  });
  active.muted ||= !calls.getState().isAudioEnabled;
  active.receive = (snapshot) => {
    if (session !== active || String(snapshot.roomId) !== String(roomId)) return;
    const state = snapshot.active ? { ...snapshot, received: performance.now() } : null;
    const trackChanged = state?.queue[0]?.id !== useRoomMusic.getState().state?.queue[0]?.id;
    useRoomMusic.setState({
      joining: false, state, ...(trackChanged || !state ? { playbackError: '' } : {}),
    });
    if (state?.queue[0]) preparePlayer(active);
    updatePlayer();
  };
  socket.on('roomMusicState', active.receive);
  musicCommand('sync');
  active.timer = setInterval(() => {
    if (useRoomMusic.getState().state) musicCommand('sync');
  }, 4000);
}
