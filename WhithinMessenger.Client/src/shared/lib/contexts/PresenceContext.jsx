import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  getPreferredStatus,
  toBackendUserStatus,
  getPresenceSnapshot,
  normalizeUserStatus,
  PRESENCE_STATUS,
} from '../utils/userStatus';
import apiClient from '../api/apiClient';
import { useAuthContext } from './AuthContext';
import { useConnectionContext } from './ConnectionContext';
import { useUserBlocks } from './UserBlockContext';

const PresenceContext = createContext(null);

const noopResolvePresence = (_userId, fallbackStatus) => fallbackStatus;
const noopGetPresence = (_userId, fallbackStatus) => getPresenceSnapshot(fallbackStatus);
const noopApplyLocalStatus = () => {};
const noopGetLastSeen = () => null;

export const PresenceProvider = ({ children }) => {
  const { user } = useAuthContext();
  const { getConnection, onReconnected } = useConnectionContext();
  const { shouldHidePresence } = useUserBlocks();
  const userId = user?.id || user?.userId || user?.Id;
  const [statusOverrides, setStatusOverrides] = useState({});
  const [lastSeenOverrides, setLastSeenOverrides] = useState({});
  const ownStatus = useRef(null);
  const pendingWrite = useRef(Promise.resolve());
  const publishPresence = useCallback((id, status) => {
    ownStatus.current = { id, status };
    const request = pendingWrite.current.then(() =>
      apiClient.put('/user/status/' + id, { status: toBackendUserStatus(status) }));
    pendingWrite.current = request.catch(() => {});
    return request;
  }, []);

  useEffect(() => {
    setStatusOverrides({});
    setLastSeenOverrides({});
    if (!userId || !getConnection) return undefined;
    let mounted = true;
    let connection;
    let retry;
    let generation = 0;
    let changed = null;

    const onUserStatusChanged = (payload) => {
      const changedUserId = payload?.userId ?? payload?.UserId;
      const changedStatus = payload?.status ?? payload?.Status;
      const changedLastSeen = payload?.lastSeen ?? payload?.LastSeen;
      if (!changedUserId || changedStatus === undefined || changedStatus === null) {
        return;
      }

      const key = String(changedUserId);
      changed?.add(key);
      const normalized = normalizeUserStatus(changedStatus);

      setStatusOverrides((prev) => {
        if (prev[key] === normalized) return prev;
        return { ...prev, [key]: normalized };
      });

      if (changedLastSeen !== undefined && changedLastSeen !== null) {
        setLastSeenOverrides((prev) => {
          if (prev[key] === changedLastSeen) return prev;
          return { ...prev, [key]: changedLastSeen };
        });
      }
    };

    const setup = async () => {
      const current = ++generation;
      clearTimeout(retry);
      try {
        const hub = await getConnection('notificationhub', userId);
        if (!mounted || current !== generation) return;
        if (connection !== hub) {
          connection?.off('UserStatusChanged', onUserStatusChanged);
          connection = hub;
          hub.on('UserStatusChanged', onUserStatusChanged);
        }
        const preferred = getPreferredStatus(userId);
        const idle = ownStatus.current?.id === userId && ownStatus.current.status === PRESENCE_STATUS.INACTIVE;
        const status = preferred === PRESENCE_STATUS.ONLINE && idle ? PRESENCE_STATUS.INACTIVE : preferred;
        await publishPresence(userId, status);
        if (!mounted || current !== generation) return;
        changed = new Set();
        const { data } = await apiClient.get('/user/presence');
        if (!mounted || current !== generation) return;
        const statuses = {};
        const times = {};
        for (const row of data) {
          if (!row.userId || changed.has(row.userId)) continue;
          statuses[row.userId] = normalizeUserStatus(row.status);
          times[row.userId] = row.lastSeen;
        }
        changed = null;
        setStatusOverrides(prev => ({ ...prev, ...statuses }));
        setLastSeenOverrides(prev => ({ ...prev, ...times }));
      } catch (error) {
        if (!mounted || current !== generation) return;
        changed = null;
        if (![401, 403, 404].includes(error.response?.status)) retry = setTimeout(setup, 10000);
      }
    };

    const unsubscribe = onReconnected(setup);
    void setup();
    return () => {
      mounted = false;
      clearTimeout(retry);
      unsubscribe();
      connection?.off('UserStatusChanged', onUserStatusChanged);
      ownStatus.current = null;
    };
  }, [userId, getConnection, onReconnected, publishPresence]);

  const applyLocalStatus = useCallback((memberUserId, status, lastSeen = null) => {
    const key = String(memberUserId ?? '');
    if (!key) return;

    const normalized = normalizeUserStatus(status);
    if (key === String(userId)) ownStatus.current = { id: userId, status: normalized };
    setStatusOverrides((prev) => {
      if (prev[key] === normalized) return prev;
      return { ...prev, [key]: normalized };
    });

    if (lastSeen !== undefined && lastSeen !== null) {
      setLastSeenOverrides((prev) => {
        if (prev[key] === lastSeen) return prev;
        return { ...prev, [key]: lastSeen };
      });
    }
  }, [userId]);

  const resolvePresence = useCallback(
    (memberUserId, fallbackStatus) => {
      const key = String(memberUserId ?? '');
      if (key && shouldHidePresence(key)) {
        return PRESENCE_STATUS.OFFLINE;
      }
      if (key && statusOverrides[key] !== undefined) {
        return statusOverrides[key];
      }
      return normalizeUserStatus(fallbackStatus);
    },
    [statusOverrides, shouldHidePresence],
  );

  const getPresence = useCallback(
    (memberUserId, fallbackStatus) =>
      getPresenceSnapshot(resolvePresence(memberUserId, fallbackStatus)),
    [resolvePresence],
  );

  const getLastSeen = useCallback(
    (memberUserId, fallbackLastSeen = null) => {
      const key = String(memberUserId ?? '');
      if (key && lastSeenOverrides[key] !== undefined) {
        return lastSeenOverrides[key];
      }
      return fallbackLastSeen;
    },
    [lastSeenOverrides],
  );

  const value = useMemo(
    () => ({
      resolvePresence,
      getPresence,
      getLastSeen,
      applyLocalStatus,
      publishPresence,
      statusOverrides,
      lastSeenOverrides,
    }),
    [
      resolvePresence,
      getPresence,
      getLastSeen,
      applyLocalStatus,
      publishPresence,
      statusOverrides,
      lastSeenOverrides,
    ],
  );

  return <PresenceContext.Provider value={value}>{children}</PresenceContext.Provider>;
};

export const usePresence = () => {
  const context = useContext(PresenceContext);
  if (!context) {
    return {
      resolvePresence: noopResolvePresence,
      getPresence: noopGetPresence,
      getLastSeen: noopGetLastSeen,
      applyLocalStatus: noopApplyLocalStatus,
      statusOverrides: {},
      lastSeenOverrides: {},
    };
  }
  return context;
};

export const useResolvedPresence = (memberUserId, fallbackStatus) => {
  const { getPresence, statusOverrides } = usePresence();

  return useMemo(
    () => getPresence(memberUserId, fallbackStatus),
    [getPresence, memberUserId, fallbackStatus, statusOverrides],
  );
};
