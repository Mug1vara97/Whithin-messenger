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
  const { state, volume } = useRoomMusic.getState();
  if (!state) return;
  const elapsed = state.playing ? (performance.now() - state.received) / 1000 : 0;
  sendPlayer({
    track: state.queue[0], position: state.position + elapsed,
    playing: state.playing, volume: session.muted ? 0 : volume,
  }).catch(() => useRoomMusic.setState({ error: 'Плеер недоступен' }));
}

export function changeRoomVolume(volume) {
  localStorage.setItem(volumeKey, String(volume));
  useRoomMusic.setState({ volume });
  updatePlayer();
}

export function musicCommand(action, options = {}) {
  const active = session;
  if (!active) return;
  if (action !== 'sync') useRoomMusic.setState({ error: '' });
  active.socket.timeout(5000).emit('roomMusic', { action, roomId: active.roomId, ...options },
    (timeout, error) => {
      if (session !== active || (!timeout && !error)) return;
      if (action === 'join') leaveRoomMusic();
      useRoomMusic.setState({ error: error || 'Сервер музыки не ответил' });
    });
}

export function leaveRoomMusic() {
  if (!session) return;
  const { socket, roomId, receive, timer, unsubscribe, handlers } = session;
  session = null;
  clearInterval(timer);
  unsubscribe();
  for (const handler of handlers) handler.then(remove => remove()).catch(() => {});
  socket.off('roomMusicState', receive);
  if (socket.connected) socket.emit('roomMusic', { action: 'leave', roomId }, () => {});
  sendPlayer(null).catch(() => {});
  useRoomMusic.setState({ state: null, joining: false, error: '', playbackError: '' });
}

export async function joinRoomMusic(api, calls) {
  if (session || !api.socket?.connected || !api.roomId) return;
  const { socket, roomId } = api;
  const active = { socket, roomId, muted: calls.getState().isGlobalAudioMuted };
  session = active;
  active.handlers = [
    window.__TAURI__.event.listen('room-player-ready', updatePlayer),
    window.__TAURI__.event.listen('music-now', ({ payload }) => {
      const { state, playbackError } = useRoomMusic.getState();
      if (session !== active || !payload.roomTrackId || payload.roomTrackId !== state?.queue[0]?.id) return;
      const message = payload.error || '';
      if (message !== playbackError) useRoomMusic.setState({ playbackError: message });
    }),
  ];
  useRoomMusic.setState({ joining: true, error: '' });
  active.unsubscribe = calls.subscribe(({ isGlobalAudioMuted }) => {
    if (active.muted === isGlobalAudioMuted) return;
    active.muted = isGlobalAudioMuted;
    updatePlayer();
  });
  active.receive = (state) => {
    if (session !== active || state.roomId !== roomId) return;
    if (state.queue[0]?.id !== useRoomMusic.getState().state?.queue[0]?.id) {
      useRoomMusic.setState({ playbackError: '' });
    }
    useRoomMusic.setState({
      joining: false, state: { ...state, received: performance.now() },
    });
    updatePlayer();
  };
  socket.on('roomMusicState', active.receive);
  try {
    await Promise.all(active.handlers);
    if (session !== active) return;
    await window.__TAURI__.core.invoke('music_prepare_window');
    if (session !== active) return;
    musicCommand('join');
    // A freshly created player webview may still be installing its event handlers.
    active.timer = setInterval(() => musicCommand('sync'), 4000);
  } catch {
    if (session !== active) return;
    leaveRoomMusic();
    useRoomMusic.setState({ error: 'Не удалось открыть плеер. Обновите Whithin.' });
  }
}
