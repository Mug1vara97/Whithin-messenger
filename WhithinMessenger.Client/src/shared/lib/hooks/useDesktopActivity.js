import { useEffect, useRef, useState } from 'react';
import { resolveActivity } from '../utils/gameActivity.mjs';
import apiClient from '../api/apiClient';

const INTERVAL_MS = 15000;
const preferenceKey = (id) => `whithin.desktopActivity.${id}`;
const hasBridge = () => typeof window.electronAPI?.getDesktopActivity === 'function';

export function useDesktopActivity(userId) {
  const [supported, setSupported] = useState(hasBridge);
  const [pref, setPref] = useState(null);
  const [activity, setActivity] = useState(null);
  const [published, setPublished] = useState(false);
  const mutations = useRef(Promise.resolve());
  const publishedFor = useRef(null);
  const mode = userId && (pref?.userId === userId
    ? pref.mode : localStorage.getItem(preferenceKey(userId)));
  const enabled = mode === 'on' || mode === 'games';
  const includeApps = mode === 'on';

  useEffect(() => {
    const syncSupport = () => setSupported(hasBridge());
    window.addEventListener('whithin-desktop-ready', syncSupport);
    syncSupport();
    return () => window.removeEventListener('whithin-desktop-ready', syncSupport);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let timer;
    let routeUnavailable = false;
    setActivity(null);
    setPublished(false);

    const queue = (mutation) => {
      const next = mutations.current.then(async () => {
        if (!cancelled) await mutation();
      });
      mutations.current = next.catch(() => {});
      return next;
    };

    if (!userId || !supported) return undefined;
    if (!enabled) {
      if (publishedFor.current === userId) {
        void queue(async () => {
          await apiClient.delete('/activity/me');
          if (publishedFor.current === userId) publishedFor.current = null;
        }).catch(() => {});
      }
      return () => { cancelled = true; };
    }

    let current = null;
    let nextHeartbeat = 0;
    const tick = async () => {
      try {
        const detected = await window.electronAPI.getDesktopActivity();
        if (cancelled) return;
        const previous = current;
        current = resolveActivity(includeApps || detected?.kind === 'game' ? detected : null, previous);
        const changed = current?.name !== previous?.name || current?.kind !== previous?.kind
          || current?.startedAt !== previous?.startedAt;
        if (changed) setActivity(current);
        if (!routeUnavailable && (changed || Date.now() >= nextHeartbeat)) {
          nextHeartbeat = 0;
          await queue(async () => {
            if (current) {
              publishedFor.current = userId;
              await apiClient.put('/activity/me', {
                name: current.name, kind: current.kind,
                startedAt: current.kind === "game" ? current.startedAt : undefined,
                applicationId: current.applicationId, iconHash: current.iconHash,
              });
            } else if (publishedFor.current === userId) {
              await apiClient.delete('/activity/me');
              publishedFor.current = null;
            }
            nextHeartbeat = Date.now() + 20000;
            if (!cancelled) setPublished(Boolean(current));
          });
        }
      } catch (error) {
        if (error?.response?.status === 404 || error?.response?.status === 405) routeUnavailable = true;
        if (!cancelled) setPublished(false);
      } finally {
        if (!cancelled) timer = window.setTimeout(tick, 5000);
      }
    };

    void tick();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [userId, enabled, supported, includeApps]);

  const setMode = (mode) => {
    if (!userId || !supported) return;
    localStorage.setItem(preferenceKey(userId), mode);
    setPref({ userId, mode });
  };
  const setEnabled = value => setMode(value ? 'games' : 'off');
  const setIncludeApps = value => setMode(value ? 'on' : 'games');
  return { supported, enabled, setEnabled, includeApps, setIncludeApps, activity: enabled ? activity : null, published: enabled && published };
}

export function useFriendGames(enabled) {
  return useActivityFeed('friends', enabled) || {};
}

export function useProfileActivity(userId, isOpen) {
  const data = useActivityFeed(userId, isOpen);
  return data?.name ? data : null;
}

function useActivityFeed(userId, isOpen) {
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!userId || !isOpen) return undefined;
    const controller = new AbortController();
    let timer;
    setResult(null);
    const read = async () => {
      try {
        const { data } = await apiClient.get(`/activity/${encodeURIComponent(userId)}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setResult({ userId, activity: data });
        timer = window.setTimeout(read, INTERVAL_MS);
      } catch (error) {
        if (controller.signal.aborted) return;
        setResult(null);
        if (error?.response?.status !== 404) timer = window.setTimeout(read, INTERVAL_MS);
      }
    };
    void read();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [userId, isOpen]);

  return isOpen && result?.userId === userId ? result?.activity : null;
}
