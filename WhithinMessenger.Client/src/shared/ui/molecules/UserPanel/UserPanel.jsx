import React, { useEffect, useState, useRef } from 'react';
import { Mic, MicOff, Headset, HeadsetOff, Settings as SettingsIcon } from '@mui/icons-material';
import { userApi } from '../../../../entities/user/api';
import { usePresence } from '../../../lib/contexts/PresenceContext';
import { useGlobalCall } from '../../../lib/hooks/useGlobalCall';
import { useCallStore } from '../../../lib/stores/callStore';
import {
  selectActiveServerDeafened,
  selectActiveServerMuted,
} from '../../../lib/voice/serverVoiceModerationState';
import {
  getOwnStatusLabel,
  getPreferredStatus,
  getUserStatusOptions,
  normalizeUserStatus,
  PRESENCE_STATUS,
} from '../../../lib/utils/userStatus';
import { useAuthContext } from '../../../lib/contexts/AuthContext';
import { PROFILE_UPDATED_EVENT, useProfileModal } from '../../../lib/contexts/ProfileModalContext';
import { resolveUserDisplayName } from '../../../lib/utils/userDisplayNameHelpers';
import UserAvatar from '../../atoms/UserAvatar';
import { UserAvatarPresenceDot } from '../../atoms/UserAvatar';
import styles from './UserPanel.module.css';

const resolveProfileDisplayName = (profile) =>
  profile?.displayName ?? profile?.DisplayName ?? null;

const resolveProfileLogin = (profile, fallbackLogin) =>
  profile?.username ?? profile?.Username ?? fallbackLogin ?? '';

const INACTIVITY_TIMEOUT_MS = 5 * 60 * 1000;

const UserPanel = ({
  userId,
  username,
  serverId = null,
}) => {
  const { user, updateUser } = useAuthContext();
  const { applyLocalStatus, resolvePresence, publishPresence } = usePresence();
  const { toggleMute, toggleGlobalAudio, isInCall } = useGlobalCall();
  const isMuted = useCallStore((state) => state.isMuted);
  const isGlobalAudioMuted = useCallStore((state) => state.isGlobalAudioMuted);
  const isServerMuted = useCallStore((state) => selectActiveServerMuted(state, serverId));
  const isServerDeafened = useCallStore((state) => selectActiveServerDeafened(state, serverId));
  const [userProfile, setUserProfile] = useState(null);
  const [currentStatus, setCurrentStatus] = useState(PRESENCE_STATUS.ONLINE);
  const [isStatusMenuOpen, setIsStatusMenuOpen] = useState(false);
  const { openOwnProfile, openSettings } = useProfileModal();
  const handleOpenOwnProfile = () => {
    const status = normalizeUserStatus(resolvePresence(userId, currentStatusRef.current));
    openOwnProfile(status);
  };
  const manualStatusRef = useRef(PRESENCE_STATUS.ONLINE);
  const currentStatusRef = useRef(PRESENCE_STATUS.ONLINE);
  const statusMenuRef = useRef(null);

  const getStorageKey = () => (userId ? `whithin:user-status:${userId}` : 'whithin:user-status');

  const syncAuthDisplayName = React.useCallback((profile) => {
    if (typeof updateUser !== 'function') return;
    const nextDisplayName = resolveProfileDisplayName(profile);
    if (nextDisplayName !== (user?.displayName ?? user?.DisplayName ?? null)) {
      updateUser({ displayName: nextDisplayName });
    }
  }, [updateUser, user?.displayName, user?.DisplayName]);

  const fetchUserProfile = React.useCallback(async () => {
    if (!userId) return;
    try {
      const data = await userApi.getProfile(userId);
      setUserProfile(data);
      syncAuthDisplayName(data);
    } catch (error) {
      console.error('Error fetching user profile:', error);
    }
  }, [userId, syncAuthDisplayName]);

  useEffect(() => {
    if (!userId) return undefined;

    const handleProfileUpdated = (event) => {
      if (String(event.detail?.userId) === String(userId)) {
        setUserProfile(event.detail);
        syncAuthDisplayName(event.detail);
      }
    };

    window.addEventListener(PROFILE_UPDATED_EVENT, handleProfileUpdated);
    return () => window.removeEventListener(PROFILE_UPDATED_EVENT, handleProfileUpdated);
  }, [userId, syncAuthDisplayName]);

  useEffect(() => {
    if (!userId) return;
    fetchUserProfile();
  }, [userId, fetchUserProfile]);

  // Keep the manual preference separate from idle and disconnect events.
  const publishStatus = React.useCallback((status) => {
    if (!userId) return;
    currentStatusRef.current = status;
    setCurrentStatus(status);
    applyLocalStatus(userId, status);
    publishPresence(userId, status)
      .catch(error => console.warn('Presence update failed:', error));
  }, [userId, applyLocalStatus, publishPresence]);

  useEffect(() => {
    if (!userId) return;
    const preferred = getPreferredStatus(userId);
    manualStatusRef.current = preferred;
    currentStatusRef.current = preferred;
    setCurrentStatus(preferred);
    applyLocalStatus(userId, preferred);
    const syncTab = event => {
      if (event.key !== `whithin:user-status:${userId}`) return;
      const next = getPreferredStatus(userId);
      manualStatusRef.current = next;
      currentStatusRef.current = next;
      setCurrentStatus(next);
      applyLocalStatus(userId, next);
    };
    window.addEventListener('storage', syncTab);
    return () => {
      window.removeEventListener('storage', syncTab);
    };
  }, [userId, applyLocalStatus]);

  useEffect(() => {
    if (!isStatusMenuOpen) return undefined;

    const handleClickOutside = (event) => {
      if (statusMenuRef.current && !statusMenuRef.current.contains(event.target)) {
        setIsStatusMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isStatusMenuOpen]);

  useEffect(() => {
    if (!isStatusMenuOpen) return undefined;

    const handleEscapeClose = (event) => {
      if (event.key === 'Escape') {
        setIsStatusMenuOpen(false);
      }
    };

    document.addEventListener('keydown', handleEscapeClose);
    return () => document.removeEventListener('keydown', handleEscapeClose);
  }, [isStatusMenuOpen]);

  const handleStatusChange = status => {
    setIsStatusMenuOpen(false);
    manualStatusRef.current = status;
    localStorage.setItem(getStorageKey(), status);
    publishStatus(status);
  };

  useEffect(() => {
    if (!userId) return;
    let timer;
    const activity = () => {
      clearTimeout(timer);
      if (manualStatusRef.current !== PRESENCE_STATUS.ONLINE) return;
      if (currentStatusRef.current === PRESENCE_STATUS.INACTIVE) publishStatus(PRESENCE_STATUS.ONLINE);
      if (isInCall) return;
      timer = window.setTimeout(() => {
        if (manualStatusRef.current === PRESENCE_STATUS.ONLINE && !useCallStore.getState().isInCall) {
          publishStatus(PRESENCE_STATUS.INACTIVE);
        }
      }, INACTIVITY_TIMEOUT_MS);
    };
    const visible = () => { if (!document.hidden) activity(); };
    const events = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'focus', 'click'];
    events.forEach(name => window.addEventListener(name, activity, { passive: true }));
    document.addEventListener('visibilitychange', visible);
    activity();
    return () => {
      clearTimeout(timer);
      events.forEach(name => window.removeEventListener(name, activity));
      document.removeEventListener('visibilitychange', visible);
    };
  }, [userId, isInCall, publishStatus]);

  if (!userId) return null;

  // One source for label + dot (PresenceContext override wins over local state).
  const displayStatus = normalizeUserStatus(
    resolvePresence(userId, currentStatus),
  );
  const displayStatusLabel = getOwnStatusLabel(displayStatus);

  const avatarColor = userProfile?.avatarColor || '#5865F2';
  const profileDisplayName =
    resolveProfileDisplayName(userProfile) ??
    user?.displayName ??
    user?.DisplayName ??
    null;
  const login = resolveProfileLogin(userProfile, username);
  const visibleName = resolveUserDisplayName({
    displayName: profileDisplayName,
    username: login,
  });

  return (
    <>
      <div className={`user-panel ${styles['user-panel']}`}>
        <div className={styles['user-panel-content']}>
          <div className="user-avatar-slot">
            <UserAvatar
              displayName={profileDisplayName}
              login={login}
              avatarUrl={userProfile?.avatar}
              avatarColor={avatarColor}
              avatarDecoration={userProfile?.avatarDecoration}
              size={40}
              onClick={handleOpenOwnProfile}
              statusIndicatorInteractive
              statusIndicator={
                <button
                  className="user-avatar-status-button"
                  onClick={() => setIsStatusMenuOpen((prev) => !prev)}
                  title={displayStatusLabel}
                  type="button"
                >
                  <UserAvatarPresenceDot userId={userId} status={displayStatus} />
                </button>
              }
            />
          </div>

          <div className={styles['user-identity']} ref={statusMenuRef}>
            <button
              className={styles['user-identity-button']}
              onClick={() => setIsStatusMenuOpen((prev) => !prev)}
              title="Изменить статус"
              type="button"
            >
              <span className={styles.username}>{visibleName || 'Пользователь'}</span>
              <span className={styles['user-status-text']}>{displayStatusLabel}</span>
            </button>

            {isStatusMenuOpen && (
              <div className={styles['status-menu']}>
                {getUserStatusOptions().map((statusOption) => (
                  <button
                    key={statusOption.value}
                    className={`${styles['status-menu-item']} ${displayStatus === statusOption.value ? styles['status-menu-item-active'] : ''}`}
                    onClick={() => handleStatusChange(statusOption.value)}
                    type="button"
                  >
                    <span
                      className={styles['status-dot']}
                      style={{ backgroundColor: statusOption.color }}
                    />
                    <span>
                      {statusOption.value === PRESENCE_STATUS.OFFLINE
                        ? 'Невидимый'
                        : statusOption.label}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className={styles['voice-controls']}>
            <button
              className={`${styles['voice-control-button']} ${isServerMuted && isMuted ? styles['voice-control-buttonModerated'] : ''} ${isMuted && !isServerMuted ? styles['voice-control-buttonMuted'] : ''}`}
              onClick={toggleMute}
              disabled={isServerMuted && isMuted}
              title={
                isServerMuted && isMuted
                  ? 'Микрофон отключён модератором'
                  : isMuted
                    ? 'Включить микрофон'
                    : 'Выключить микрофон'
              }
              type="button"
            >
              {isMuted ? <MicOff fontSize="small" /> : <Mic fontSize="small" />}
            </button>

            <button
              className={`${styles['voice-control-button']} ${isServerDeafened && isGlobalAudioMuted ? styles['voice-control-buttonModerated'] : ''} ${isGlobalAudioMuted && !isServerDeafened ? styles['voice-control-buttonMuted'] : ''}`}
              onClick={toggleGlobalAudio}
              disabled={isServerDeafened && isGlobalAudioMuted}
              title={
                isServerDeafened && isGlobalAudioMuted
                  ? 'Звук отключён модератором'
                  : !isGlobalAudioMuted
                    ? 'Выключить звук'
                    : 'Включить звук'
              }
              type="button"
            >
              {!isGlobalAudioMuted ? <Headset fontSize="small" /> : <HeadsetOff fontSize="small" />}
            </button>

            <button
              className={styles['voice-control-button']}
              onClick={() => openSettings('account')}
              title="Настройки"
              type="button"
            >
              <SettingsIcon fontSize="small" />
            </button>
          </div>
        </div>
      </div>
    </>
  );
};

export default UserPanel;
