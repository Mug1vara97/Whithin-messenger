import { useState, useEffect } from 'react';
import { elapsedTime } from '../utils/gameActivity.mjs';

export default function useElapsedTime(startedAt) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!startedAt) return undefined;
    let timer;
    function sync() {
      window.clearInterval(timer);
      if (document.hidden) return;
      setNow(Date.now());
      timer = window.setInterval(() => setNow(Date.now()), 1000);
    }
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [startedAt]);

  return elapsedTime(startedAt, now);
}
