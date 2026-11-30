import { libraryIdFor, useLibrary } from '../store/library';
import { usePlayer } from '../store/player';
import { emitTo, listen } from './tauri';

/**
 * Mirrors playback to the site's titlebar mini player (webview "main") and the floating
 * mini player window, and executes the
 * commands it sends back, so the music can be controlled without opening the player.
 */
const SITE = { kind: 'Webview', label: 'main' };
const MINI = { kind: 'WebviewWindow', label: 'mini-player' };
const MIN_INTERVAL_MS = 250;
const acknowledged = {};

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
  });
  publish();
}
