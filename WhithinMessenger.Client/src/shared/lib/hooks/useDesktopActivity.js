import { useEffect, useRef, useState } from 'react';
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
  const enabled = Boolean(userId && (pref?.userId === userId
    ? pref.enabled
    : localStorage.getItem(preferenceKey(userId)) === 'on'));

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
    const tick = async () => {
      try {
        const detected = await window.electronAPI.getDesktopActivity();
        if (cancelled) return;
        const previous = current;
        current = detected ? {
          ...detected,
          startedAt: previous?.name === detected.name && previous.kind === detected.kind
            ? previous.startedAt : new Date().toISOString(),
        } : null;
        setActivity(current);
        if (!routeUnavailable) {
          await queue(async () => {
            if (current) {
              publishedFor.current = userId;
              await apiClient.put('/activity/me', {
                name: current.name, kind: current.kind,
                applicationId: current.applicationId, iconHash: current.iconHash,
              });
            } else if (publishedFor.current === userId) {
              await apiClient.delete('/activity/me');
              publishedFor.current = null;
            }
            if (!cancelled) setPublished(Boolean(current));
          });
        }
      } catch (error) {
        if (error?.response?.status === 404 || error?.response?.status === 405) routeUnavailable = true;
        if (!cancelled) setPublished(false);
      } finally {
        if (!cancelled) timer = window.setTimeout(tick, INTERVAL_MS);
      }
    };

    void tick();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [userId, enabled, supported]);

  const setEnabled = (value) => {
    if (!userId || !supported) return;
    localStorage.setItem(preferenceKey(userId), value ? 'on' : 'off');
    setPref({ userId, enabled: value });
  };
  return { supported, enabled, setEnabled, activity: enabled ? activity : null, published: enabled && published };
}

export function useProfileActivity(userId, isOpen) {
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
        setResult(data?.name ? { userId, activity: data } : null);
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
