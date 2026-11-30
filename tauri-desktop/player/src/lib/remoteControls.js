import { useEffect, useRef, useState } from 'react';
import { emitTo } from './tauri';

const PLAYER = { kind: 'Webview', label: 'music' };
const requestPrefix = Math.random().toString(36) + ':';
let requestNumber = 0;

export const sendMusicAction = (action, args) => emitTo(PLAYER, 'music-remote', { action, ...args });

export function useRemoteSlider(now, action, value, trackId) {
  const [pending, setPending] = useState(null);
  const timeout = useRef(null);
  useEffect(() => () => clearTimeout(timeout.current), []);

  const acknowledged = now?.acknowledged?.[action];
  const waiting = pending && pending.id !== acknowledged && pending.trackId === trackId;
  useEffect(() => {
    if (pending && !waiting) {
      clearTimeout(timeout.current);
      setPending(null);
    }
  }, [pending, waiting]);

  return [waiting ? pending.value : value, (next) => {
    const id = requestPrefix + (++requestNumber);
    setPending({ id, trackId, value: next });
    clearTimeout(timeout.current);
    timeout.current = setTimeout(() => setPending(null), 2000);
    sendMusicAction(action, { value: next, requestId: id, trackId });
  }];
}

