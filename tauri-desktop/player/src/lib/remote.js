import { libraryIdFor, useLibrary } from '../store/library';
import { usePlayer } from '../store/player';
import { emitTo, listen } from './tauri';
import { engine, mediaKeys } from './engine';

/**
 * Mirrors playback to the site's titlebar mini player (webview "main") and the floating
 * mini player window, and executes the
 * commands it sends back, so the music can be controlled without opening the player.
 */
const SITE = { kind: 'Webview', label: 'main' };
const MINI = { kind: 'WebviewWindow', label: 'mini-player' };
const MIN_INTERVAL_MS = 250;
const acknowledged = {};
let personalQueue = null;

function syncRoom(value) {
  const player = usePlayer.getState();
  if (!value?.track) {
    if (personalQueue && player.source === 'voice-room') {
      player.halt();
      usePlayer.setState({ ...personalQueue, roomEnded: false });
      mediaKeys.setTrack(player.current());
    }
    personalQueue = null;
    return;
  }
  const { track, position, playing, volume } = value;
  if (player.source !== 'voice-room') {
    const { queue, original, index, source, shuffle, repeat, duration, position, volume } = player;
    personalQueue = { queue, original, index, source, shuffle, repeat, duration, position, volume, error: null };
  }
  if (player.source !== 'voice-room' || player.current()?.id !== track.id) {
    player.halt();
    usePlayer.setState({
      queue: [track], original: [track], index: 0, source: 'voice-room', shuffle: false,
      repeat: 'off', position, duration: track.durationSeconds, volume, error: null, roomEnded: false,
    });
    mediaKeys.setTrack(track);
    if (playing) player.load(position);
    return;
  }
  if (player.volume !== volume) player.setVolume(volume);
  if (player.error || player.roomEnded) return;
  if (!player.buffering && Math.abs(player.position - position) > 1.5) player.seek(position);
  if (playing !== player.playing) player.togglePlay();
}

function snapshot() {
  const player = usePlayer.getState();
  const track = player.current();
  return {
    track: track
      ? {
          videoId: track.videoId,
          title: track.title,
          artist: track.artist,
          thumbnailUrl: track.thumbnailUrl || null,
        }
      : null,
    playing: player.playing,
    buffering: player.buffering,
    position: player.position,
    duration: player.duration,
    volume: player.volume,
    acknowledged: { ...acknowledged },
    shuffle: player.shuffle,
    repeat: player.repeat,
    error: player.error,
    roomTrackId: player.source === 'voice-room' ? track?.id : null,
    saved: libraryIdFor(useLibrary.getState(), track) !== null,
  };
}

let timer = null;
let lastSent = 0;

function publish() {
  if (timer) return;
  const wait = Math.max(0, MIN_INTERVAL_MS - (Date.now() - lastSent));
  timer = setTimeout(() => {
    timer = null;
    lastSent = Date.now();
    const now = snapshot();
    emitTo(SITE, 'music-now', now);
    emitTo(MINI, 'music-now', now);
  }, wait);
}

const ACTIONS = {
  roomSync: syncRoom,
  sync: () => {},
  togglePlay: () => usePlayer.getState().togglePlay(),
  next: () => usePlayer.getState().next(),
  previous: () => usePlayer.getState().previous(),
  seek: (value) => usePlayer.getState().seek(Number(value) || 0),
  setVolume: (value) => usePlayer.getState().setVolume(Number(value)),
  toggleMute: () => usePlayer.getState().toggleMute(),
  toggleShuffle: () => usePlayer.getState().toggleShuffle(),
  cycleRepeat: () => usePlayer.getState().cycleRepeat(),
  toggleSaved: () => useLibrary.getState().toggle(usePlayer.getState().current()),
};

export function initRemote() {
  engine.subscribe(event => {
    if (event.event !== 'waveform') return;
    const player = usePlayer.getState();
    if (player.source === 'voice-room' && player.playing) {
      emitTo(SITE, 'room-music-waveform', { trackId: player.current()?.id, kind: event.kind, levels: event.levels });
    }
  });
  usePlayer.subscribe(publish);
  useLibrary.subscribe((state, previous) => state.ids !== previous.ids && publish());
  listen('music-remote', (payload) => {
    const action = payload?.action;
    if (!Object.hasOwn(ACTIONS, action)) return;
    const trackChanged = action === 'seek' && typeof payload.requestId === 'string' &&
      payload.trackId !== usePlayer.getState().current()?.videoId;
    if (!trackChanged) ACTIONS[action](payload.value);
    if ((action === 'seek' || action === 'setVolume') && typeof payload.requestId === 'string') {
      acknowledged[action] = payload.requestId;
    }
    publish();
  }).then(() => emitTo(SITE, 'room-player-ready', {}));
  publish();
}
