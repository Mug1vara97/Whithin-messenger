import { Devices } from '../../Together';
import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { readNoiseSuppressionEnabled } from '../../../lib/utils/voiceCallAudioSettings';
import CloseIcon from '@mui/icons-material/Close';
import PersonOutlineIcon from '@mui/icons-material/PersonOutline';
import PaletteOutlinedIcon from '@mui/icons-material/PaletteOutlined';
import HeadsetIcon from '@mui/icons-material/Headset';
import GraphicEqIcon from '@mui/icons-material/GraphicEq';
import TuneIcon from '@mui/icons-material/Tune';
import NotificationsOutlinedIcon from '@mui/icons-material/NotificationsOutlined';
import KeyboardOutlinedIcon from '@mui/icons-material/KeyboardOutlined';
import SmartToyOutlinedIcon from '@mui/icons-material/SmartToyOutlined';
import { Mic, Headset, GraphicEq, RestartAlt, Check } from '@mui/icons-material';
import BotDeveloperPanel from '../../molecules/BotDeveloperPanel/BotDeveloperPanel';
import hotkeyStorage from '../../../lib/utils/hotkeyStorage';
import { soundpadBridge } from '../../../lib/soundpad/soundpadBridge';
import { useAuthContext } from '../../../lib/contexts/AuthContext';
import { userApi } from '../../../../entities/user/api/userApi';
import SoundpadSoundsContent from '../SoundpadSoundsModal/SoundpadSoundsContent';
import { SoundpadRemotePlaybackSetting } from '../../molecules/SoundpadRemotePlaybackSetting';
import { ParticipantVolumeSettings } from '../../molecules/ParticipantVolumeSettings';
import { ProfileCustomizeSection } from '../../molecules/ProfileCustomizeSection';
import SettingsWakeSlider from '../../atoms/WakeSlider/SettingsWakeSlider';
import {
  getThemePresetId,
  persistThemePreset,
  THEME_PRESET_LIST,
} from '../../../lib/theme/appTheme';
import {
  addThemeToLibrary,
  getInstalledThemeIds,
  getInstalledThemePresets,
  subscribeUserThemeLibrary,
} from '../../../lib/theme/userThemeLibrary';
import { openDiscovery } from '../../../lib/utils/discoveryEvents';
import {
  getInterfaceDesignId,
  persistInterfaceDesign,
  INTERFACE_DESIGNS,
} from '../../../lib/theme/interfaceDesignSettings';
import { openThemeColorsWindow } from '../../../lib/theme/openThemeColorsWindow';
import {
  getInAppNotificationsEnabled,
  setInAppNotificationsEnabled,
  getNotificationPosition,
  setNotificationPosition,
  getSoundNotificationsEnabled,
  setSoundNotificationsEnabled,
  getNotificationSoundVolume,
  setNotificationSoundVolume,
  NOTIFICATION_POSITION_OPTIONS,
} from '../../../lib/utils/inAppNotificationSettings';
import { syncDesktopNotificationSettings, dismissAllDesktopNotifications } from '../../../lib/utils/desktopNotificationBridge';
import {
  getActiveCallOverlayEnabled,
  setActiveCallOverlayEnabled,
  getActiveCallOverlayCoords,
  setActiveCallOverlayCoords,
} from '../../../lib/utils/activeCallOverlaySettings';
import { syncDesktopActiveCallOverlaySettings } from '../../../lib/utils/desktopActiveCallOverlayBridge';
import { getSnowEnabled, isDesktopApp, setSnowEnabled } from '../../../lib/seasonal/snowSettings';
import {
  DISPLAY_NAME_MAX_LENGTH,
  resolveUserDisplayName,
} from '../../../lib/utils/userDisplayNameHelpers';
import { AppSoundSettingsSection } from '../../molecules/AppSoundSettingsSection/AppSoundSettingsSection';
import { AudioSettingsSection } from '../../molecules/AudioSettingsSection';
import { FrostedGlassSettingsSection } from '../../molecules/FrostedGlassSettingsSection/FrostedGlassSettingsSection';
import { ActiveCallOverlayPositionPicker } from '../../molecules/ActiveCallOverlayPositionPicker/ActiveCallOverlayPositionPicker';
import ProfileActivity from '../ProfileModal/ProfileActivity';
import './SettingsModal.css';
import { appToast } from '../../../lib/utils/appToast';

const BASE_TABS = [
  { id: 'account', label: 'Аккаунт', icon: PersonOutlineIcon },
  { id: 'appearance', label: 'Оформление', icon: PaletteOutlinedIcon },
  { id: 'audio', label: 'Аудио', icon: HeadsetIcon },
  { id: 'soundpad', label: 'Саундпад', icon: GraphicEqIcon, electronOnly: true },
  { id: 'interface', label: 'Интерфейс', icon: TuneIcon },
  { id: 'notifications', label: 'Уведомления', icon: NotificationsOutlinedIcon },
  { id: 'hotkeys', label: 'Горячие клавиши', icon: KeyboardOutlinedIcon },
  { id: 'developers', label: 'Боты', icon: SmartToyOutlinedIcon },
];

const SettingsPanel = ({ title, description, children }) => (
  <section className="settings-panel">
    {title && <h3 className="settings-panel__title">{title}</h3>}
    {description && <p className="settings-panel__desc">{description}</p>}
    <div className="settings-panel__card">{children}</div>
  </section>
);

const SettingsRow = ({ title, description, children, icon }) => (
  <div className="settings-row">
    <div className="settings-row__info">
      {title && (
        <span className={`settings-row__title${icon ? ' settings-row__title--with-icon' : ''}`}>
          {icon}
          {title}
        </span>
      )}
      {description && <p className="settings-row__desc">{description}</p>}
    </div>
    {children && <div className="settings-row__control">{children}</div>}
  </div>
);

const SettingsToggle = ({ id, checked, onChange, label, description, disabled = false }) => (
  <div className="settings-row">
    <div className="settings-row__info">
      <label htmlFor={id} className="settings-row__title">
        {label}
      </label>
      {description && <p className="settings-row__desc">{description}</p>}
    </div>
    <label className={`settings-switch${disabled ? ' settings-switch--disabled' : ''}`} htmlFor={id}>
      <input id={id} type="checkbox" checked={checked} onChange={onChange} disabled={disabled} />
      <span className="settings-switch__slider" />
    </label>
  </div>
);

const SettingsModal = ({ desktopActivity, isOpen, onClose, initialTab = 'account', onProfileUpdated }) => {
  const navigate = useNavigate();
  const { user, logout } = useAuthContext();
  const userId = user?.id || user?.Id;
  const username = user?.username || user?.Username || user?.userName || 'Пользователь';
  const userEmail = user?.email || user?.Email;

  const [noiseSuppression, setNoiseSuppression] = useState(readNoiseSuppressionEnabled);

  const [hotkeys, setHotkeys] = useState(() => hotkeyStorage.getHotkeys());
  const [editingHotkey, setEditingHotkey] = useState(null);
  const [tempKey, setTempKey] = useState('');
  const [soundNotificationsEnabled, setSoundNotificationsEnabledState] = useState(() => getSoundNotificationsEnabled());
  const [notificationSoundVolume, setNotificationSoundVolumeState] = useState(() => getNotificationSoundVolume());
  const [inAppNotificationsEnabled, setInAppNotificationsEnabledState] = useState(() => getInAppNotificationsEnabled());
  const [notificationPosition, setNotificationPositionState] = useState(() => getNotificationPosition());
  const [activeCallOverlayEnabled, setActiveCallOverlayEnabledState] = useState(() => getActiveCallOverlayEnabled());
  const [activeCallOverlayCoords, setActiveCallOverlayCoordsState] = useState(() => getActiveCallOverlayCoords());
  const [snowEnabled, setSnowEnabledState] = useState(() => getSnowEnabled());

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordMessage, setPasswordMessage] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [isChangingPassword, setIsChangingPassword] = useState(false);

  const [newEmail, setNewEmail] = useState('');
  const [emailPassword, setEmailPassword] = useState('');
  const [emailMessage, setEmailMessage] = useState('');
  const [emailError, setEmailError] = useState('');
  const [isChangingEmail, setIsChangingEmail] = useState(false);
  const [displayNameDraft, setDisplayNameDraft] = useState('');
  const [displayNameMessage, setDisplayNameMessage] = useState('');
  const [displayNameError, setDisplayNameError] = useState('');
  const [isChangingDisplayName, setIsChangingDisplayName] = useState(false);
  const [deleteAccountPassword, setDeleteAccountPassword] = useState('');
  const [deleteAccountConfirm, setDeleteAccountConfirm] = useState('');
  const [deleteAccountError, setDeleteAccountError] = useState('');
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [accountProfile, setAccountProfile] = useState(null);
  const [activeTab, setActiveTab] = useState(initialTab);
  const [themePresetId, setThemePresetId] = useState(() => getThemePresetId());
  const [installedThemeIds, setInstalledThemeIds] = useState(() => getInstalledThemeIds());
  const [interfaceDesignId, setInterfaceDesignId] = useState(() => getInterfaceDesignId());

  const installedThemePresets = useMemo(() => getInstalledThemePresets(), [installedThemeIds]);

  const selectableThemePresets = useMemo(() => {
    const presets = [...installedThemePresets];
    if (themePresetId && !presets.some((preset) => preset.id === themePresetId)) {
      const activePreset = THEME_PRESET_LIST.find((preset) => preset.id === themePresetId);
      if (activePreset) {
        presets.unshift(activePreset);
      }
    }
    return presets;
  }, [installedThemePresets, themePresetId]);

  const isElectron = soundpadBridge.isElectronAvailable();
  const tabs = useMemo(
    () => BASE_TABS.filter((tab) => !tab.electronOnly || isElectron),
    [isElectron]
  );

  const activeTabMeta = tabs.find((tab) => tab.id === activeTab) || tabs[0];
  const visibleName = resolveUserDisplayName({
    displayName: accountProfile?.displayName,
    username,
  });

  useEffect(() => {
    if (!isOpen) return undefined;
    return subscribeUserThemeLibrary(setInstalledThemeIds);
  }, [isOpen]);

  useEffect(() => {
    const handleThemePresetChanged = () => {
      setThemePresetId(getThemePresetId());
      setInstalledThemeIds(getInstalledThemeIds());
    };

    window.addEventListener('themePresetChanged', handleThemePresetChanged);
    return () => window.removeEventListener('themePresetChanged', handleThemePresetChanged);
  }, []);

  useEffect(() => {
    if (!isOpen || !userId) {
      setAccountProfile(null);
      return undefined;
    }

    let cancelled = false;

    userApi
      .getProfile(userId)
      .then((data) => {
        if (cancelled) return;
        setAccountProfile(data);
        setDisplayNameDraft(data?.displayName || '');
      })
      .catch((error) => {
        console.error('Error loading account profile:', error);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, userId]);

  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden';
      const valid = tabs.some((tab) => tab.id === initialTab);
      setActiveTab(valid ? initialTab : 'account');
    } else {
      document.body.style.overflow = 'unset';
    }

    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isOpen, initialTab, tabs]);

  useEffect(() => {
    if (!isOpen) return undefined;

    const onKeyDown = (event) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    localStorage.setItem('noiseSuppression', JSON.stringify(noiseSuppression));
    window.dispatchEvent(
      new CustomEvent('noiseSuppressionChanged', {
        detail: { enabled: noiseSuppression },
      })
    );
  }, [noiseSuppression]);

  useEffect(() => {
    setSoundNotificationsEnabled(soundNotificationsEnabled);
  }, [soundNotificationsEnabled]);

  useEffect(() => {
    setNotificationSoundVolume(notificationSoundVolume);
  }, [notificationSoundVolume]);

  useEffect(() => {
    setInAppNotificationsEnabled(inAppNotificationsEnabled);
    if (!inAppNotificationsEnabled) {
      dismissAllDesktopNotifications();
    }
  }, [inAppNotificationsEnabled]);

  useEffect(() => {
    setNotificationPosition(notificationPosition);
    syncDesktopNotificationSettings();
  }, [notificationPosition]);

  useEffect(() => {
    setActiveCallOverlayEnabled(activeCallOverlayEnabled);
  }, [activeCallOverlayEnabled]);

  useEffect(() => {
    setActiveCallOverlayCoords(activeCallOverlayCoords);
    syncDesktopActiveCallOverlaySettings();
  }, [activeCallOverlayCoords]);

  const handleHotkeyEdit = (action) => {
    setEditingHotkey(action);
    setTempKey(hotkeys[action] || '');
  };

  const handleHotkeyCancel = () => {
    setEditingHotkey(null);
    setTempKey('');
  };

  const handleHotkeySave = (action) => {
    if (tempKey) {
      const usedBy = hotkeyStorage.isKeyUsed(tempKey, action);
      if (usedBy) {
        appToast.alert(`Клавиша "${tempKey}" уже используется для: ${getActionName(usedBy)}`);
        return;
      }
    }

    const newHotkeys = { ...hotkeys, [action]: tempKey };
    setHotkeys(newHotkeys);
    hotkeyStorage.saveHotkeys(newHotkeys);
    setEditingHotkey(null);
    setTempKey('');
    window.dispatchEvent(new CustomEvent('hotkeySettingsChanged'));
  };

  const handleHotkeyKeyDown = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
    setTempKey(hotkeyStorage.parseKeyEvent(e));
  };

  const handleHotkeyMouseDown = (e) => {
    if (e.button === 3 || e.button === 4 || e.button === 1) {
      e.preventDefault();
      e.stopPropagation();
      setTempKey(hotkeyStorage.parseMouseEvent(e));
    }
  };

  const handleHotkeyMouseUp = (e) => {
    if (e.button === 3 || e.button === 4) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const handleHotkeyReset = () => {
    if (window.confirm('Сбросить все горячие клавиши к значениям по умолчанию?')) {
      hotkeyStorage.resetToDefaults();
      setHotkeys(hotkeyStorage.getHotkeys());
      window.dispatchEvent(new CustomEvent('hotkeySettingsChanged'));
    }
  };

  const resetPasswordForm = () => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
  };

  const handleChangePassword = async (e) => {
    e.preventDefault();
    setPasswordMessage('');
    setPasswordError('');

    if (newPassword.length < 6) {
      setPasswordError('Новый пароль должен быть не короче 6 символов');
      return;
    }

    if (newPassword !== confirmPassword) {
      setPasswordError('Пароли не совпадают');
      return;
    }

    setIsChangingPassword(true);
    try {
      const response = await userApi.changePassword({ currentPassword, newPassword });
      const confirmationEmail =
        response?.confirmationEmail || response?.ConfirmationEmail || userEmail;
      setPasswordMessage(
        response?.message ||
          `Письмо с подтверждением отправлено на ${confirmationEmail || 'ваш email'}`
      );
      resetPasswordForm();
    } catch (error) {
      setPasswordError(error.message || 'Не удалось сменить пароль');
    } finally {
      setIsChangingPassword(false);
    }
  };

  const handleChangeDisplayName = async (e) => {
    e.preventDefault();
    setDisplayNameMessage('');
    setDisplayNameError('');

    if (!userId) return;

    setIsChangingDisplayName(true);
    try {
      const result = await userApi.updateDisplayName(userId, displayNameDraft.trim() || null);
      const updatedProfile = {
        ...(accountProfile || {}),
        userId,
        username: result?.username ?? accountProfile?.username ?? username,
        displayName: result?.displayName ?? null,
      };
      setAccountProfile(updatedProfile);
      setDisplayNameDraft(updatedProfile.displayName || '');
      onProfileUpdated?.(updatedProfile);
      setDisplayNameMessage('Ник обновлён');
    } catch (error) {
      setDisplayNameError(error.message || 'Не удалось обновить ник');
    } finally {
      setIsChangingDisplayName(false);
    }
  };

  const handleChangeEmail = async (e) => {
    e.preventDefault();
    setEmailMessage('');
    setEmailError('');

    if (!newEmail.trim()) {
      setEmailError('Укажите новый email');
      return;
    }

    setIsChangingEmail(true);
    try {
      const response = await userApi.changeEmail({
        newEmail: newEmail.trim(),
        currentPassword: emailPassword,
      });
      const pendingEmail = response?.pendingEmail || response?.PendingEmail || newEmail.trim();
      setEmailMessage(
        response?.message || `Письмо с подтверждением отправлено на ${pendingEmail}`
      );
      setNewEmail('');
      setEmailPassword('');
    } catch (error) {
      setEmailError(error.message || 'Не удалось сменить email');
    } finally {
      setIsChangingEmail(false);
    }
  };

  const handleDeleteAccount = async (e) => {
    e.preventDefault();
    setDeleteAccountError('');

    if (!deleteAccountPassword) {
      setDeleteAccountError('Введите пароль');
      return;
    }

    if (deleteAccountConfirm.trim().toLowerCase() !== String(username).trim().toLowerCase()) {
      setDeleteAccountError('Введите ваш логин для подтверждения');
      return;
    }

    const confirmed = window.confirm(
      'Удалить аккаунт без возможности восстановления? Будут удалены личные чаты, серверы, профиль и сообщения.',
    );
    if (!confirmed) return;

    setIsDeletingAccount(true);
    try {
      await userApi.deleteAccount({ password: deleteAccountPassword });
      onClose();
      await logout();
      navigate('/login', { replace: true });
    } catch (error) {
      setDeleteAccountError(error.message || 'Не удалось удалить аккаунт');
    } finally {
      setIsDeletingAccount(false);
    }
  };

  const getActionName = (action) => {
    const actionNames = {
      toggleMic: 'Переключить микрофон',
      toggleAudio: 'Переключить наушники',
      toggleSoundpadPanel: 'Панель саундпада',
    };
    return actionNames[action] || action;
  };

  const renderHotkeyRow = (action, icon, title, description) => (
    <SettingsRow key={action} title={title} description={description} icon={icon}>
      {editingHotkey === action ? (
        <>
          <input
            type="text"
            className="settings-hotkey-input"
            value={hotkeyStorage.formatKey(tempKey)}
            onKeyDown={handleHotkeyKeyDown}
            onMouseDown={handleHotkeyMouseDown}
            onMouseUp={handleHotkeyMouseUp}
            placeholder="Нажмите клавишу..."
            autoFocus
            readOnly
          />
          <button
            className="settings-icon-btn settings-icon-btn--save"
            type="button"
            onClick={() => handleHotkeySave(action)}
            aria-label="Сохранить"
          >
            <Check fontSize="small" />
          </button>
          <button
            className="settings-icon-btn settings-icon-btn--cancel"
            type="button"
            onClick={handleHotkeyCancel}
            aria-label="Отмена"
          >
            <CloseIcon fontSize="small" />
          </button>
        </>
      ) : (
        <>
          <span className="settings-hotkey">{hotkeyStorage.formatKey(hotkeys[action])}</span>
          <button
            className="settings-btn settings-btn--ghost"
            type="button"
            onClick={() => handleHotkeyEdit(action)}
          >
            Изменить
          </button>
        </>
      )}
    </SettingsRow>
  );

  const renderTabContent = () => {
    switch (activeTab) {
      case 'account':
        return (
          <>
            {desktopActivity?.supported && (
              <SettingsPanel title="Игровая активность">
                <ProfileActivity activity={desktopActivity.activity} settings={desktopActivity} />
              </SettingsPanel>
            )}
            <SettingsPanel title="Сеансы устройств"><Devices /></SettingsPanel>
            <SettingsPanel title="Логин">
              <SettingsRow
                title="Имя для входа"
                description="Используется при авторизации. Изменить нельзя."
              >
                <span className="settings-row__value">@{username}</span>
              </SettingsRow>
            </SettingsPanel>

            <SettingsPanel
              title="Ник"
              description="Отображается в чатах, списках участников и профиле. Если не задан — показывается логин."
            >
              <form onSubmit={handleChangeDisplayName}>
                {displayNameError && (
                  <div className="settings-alert settings-alert--error">{displayNameError}</div>
                )}
                {displayNameMessage && (
                  <div className="settings-alert settings-alert--success">{displayNameMessage}</div>
                )}
                <div className="settings-field">
                  <label htmlFor="settings-display-name">Отображаемое имя</label>
                  <input
                    id="settings-display-name"
                    type="text"
                    value={displayNameDraft}
                    onChange={(e) => setDisplayNameDraft(e.target.value)}
                    placeholder={username}
                    maxLength={DISPLAY_NAME_MAX_LENGTH}
                    autoComplete="nickname"
                  />
                </div>
                <div className="settings-form-actions">
                  <button
                    type="submit"
                    className="settings-btn settings-btn--primary"
                    disabled={isChangingDisplayName}
                  >
                    {isChangingDisplayName ? 'Сохранение…' : 'Сохранить ник'}
                  </button>
                </div>
              </form>
            </SettingsPanel>

            <SettingsPanel title="Email">
              <SettingsRow title="Текущий email">
                <span className="settings-row__value">{userEmail || '—'}</span>
              </SettingsRow>
            </SettingsPanel>

            <SettingsPanel
              title="Смена email"
              description="На новый адрес придёт письмо с подтверждением."
            >
              <form onSubmit={handleChangeEmail}>
                {emailError && <div className="settings-alert settings-alert--error">{emailError}</div>}
                {emailMessage && (
                  <div className="settings-alert settings-alert--success">{emailMessage}</div>
                )}
                <div className="settings-field">
                  <label htmlFor="settings-new-email">Новый email</label>
                  <input
                    id="settings-new-email"
                    type="email"
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="new@example.com"
                    autoComplete="email"
                  />
                </div>
                <div className="settings-field">
                  <label htmlFor="settings-email-password">Текущий пароль</label>
                  <input
                    id="settings-email-password"
                    type="password"
                    value={emailPassword}
                    onChange={(e) => setEmailPassword(e.target.value)}
                    placeholder="Подтвердите паролем"
                    autoComplete="current-password"
                  />
                </div>
                <div className="settings-form-actions">
                  <button type="submit" className="settings-btn settings-btn--primary" disabled={isChangingEmail}>
                    {isChangingEmail ? 'Отправка…' : 'Сменить email'}
                  </button>
                </div>
              </form>
            </SettingsPanel>

            <SettingsPanel
              title="Смена пароля"
              description="После смены пароля потребуется подтверждение по email."
            >
              <form onSubmit={handleChangePassword}>
                {passwordError && (
                  <div className="settings-alert settings-alert--error">{passwordError}</div>
                )}
                {passwordMessage && (
                  <div className="settings-alert settings-alert--success">{passwordMessage}</div>
                )}
                <div className="settings-field">
                  <label htmlFor="settings-current-password">Текущий пароль</label>
                  <input
                    id="settings-current-password"
                    type="password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    autoComplete="current-password"
                  />
                </div>
                <div className="settings-field">
                  <label htmlFor="settings-new-password">Новый пароль</label>
                  <input
                    id="settings-new-password"
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    autoComplete="new-password"
                  />
                </div>
                <div className="settings-field">
                  <label htmlFor="settings-confirm-password">Повторите новый пароль</label>
                  <input
                    id="settings-confirm-password"
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    autoComplete="new-password"
                  />
                </div>
                <div className="settings-form-actions">
                  <button
                    type="submit"
                    className="settings-btn settings-btn--primary"
                    disabled={isChangingPassword}
                  >
                    {isChangingPassword ? 'Отправка…' : 'Сменить пароль'}
                  </button>
                </div>
              </form>
            </SettingsPanel>

            <SettingsPanel
              title="Удаление аккаунта"
              description="Безвозвратно удалит аккаунт, личные чаты, серверы, профиль и ваши сообщения."
            >
              <form onSubmit={handleDeleteAccount}>
                {deleteAccountError && (
                  <div className="settings-alert settings-alert--error">{deleteAccountError}</div>
                )}
                <div className="settings-field">
                  <label htmlFor="settings-delete-password">Пароль</label>
                  <input
                    id="settings-delete-password"
                    type="password"
                    value={deleteAccountPassword}
                    onChange={(event) => setDeleteAccountPassword(event.target.value)}
                    autoComplete="current-password"
                  />
                </div>
                <div className="settings-field">
                  <label htmlFor="settings-delete-confirm">
                    Введите логин <strong>@{username}</strong> для подтверждения
                  </label>
                  <input
                    id="settings-delete-confirm"
                    type="text"
                    value={deleteAccountConfirm}
                    onChange={(event) => setDeleteAccountConfirm(event.target.value)}
                    placeholder={username}
                    autoComplete="off"
                  />
                </div>
                <div className="settings-form-actions">
                  <button
                    type="submit"
                    className="settings-btn settings-btn--danger"
                    disabled={isDeletingAccount}
                  >
                    {isDeletingAccount ? 'Удаление…' : 'Удалить аккаунт'}
                  </button>
                </div>
              </form>
            </SettingsPanel>
          </>
        );

      case 'appearance':
        return (
          <ProfileCustomizeSection
            userId={userId}
            username={username}
            active={isOpen && activeTab === 'appearance'}
            onProfileUpdated={onProfileUpdated}
          />
        );

      case 'audio':
        return (
          <>
            <SettingsPanel title="Устройства и громкость">
              <div className="settings-embedded-block">
                <AudioSettingsSection active={isOpen && activeTab === 'audio'} />
              </div>
            </SettingsPanel>

            <SettingsPanel title="Микрофон">
              <SettingsToggle
                id="settings-noise-suppression"
                checked={noiseSuppression}
                onChange={() => setNoiseSuppression((prev) => !prev)}
                label="Подавление шума"
                description="Убирает фоновый шум с микрофона во время звонков."
              />
            </SettingsPanel>

            <SettingsPanel title="Звонки">
              <SoundpadRemotePlaybackSetting variant="settings-row" />
            </SettingsPanel>

            <SettingsPanel
              title="Громкость участников"
              description="Сохранённые уровни применяются при следующем звонке с участником."
            >
              <div className="settings-embedded-block">
                <ParticipantVolumeSettings />
              </div>
            </SettingsPanel>

            <SettingsPanel title="Звуковые эффекты">
              <AppSoundSettingsSection />
            </SettingsPanel>
          </>
        );

      case 'soundpad':
        return <SoundpadSoundsContent active={isOpen && activeTab === 'soundpad'} />;

      case 'interface':
        return (
          <>
            <SettingsPanel
              title="Стиль интерфейса"
              description="Изменяет компоновку и форму элементов, не только цвета."
            >
              <SettingsRow title="Режим оформления">
                <select
                  className="settings-select"
                  value={interfaceDesignId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setInterfaceDesignId(nextId);
                    persistInterfaceDesign(nextId);
                    const design = INTERFACE_DESIGNS.find((item) => item.id === nextId);
                    if (design?.suggestedThemeId) {
                      addThemeToLibrary(design.suggestedThemeId);
                      setThemePresetId(design.suggestedThemeId);
                      persistThemePreset(design.suggestedThemeId);
                      setInstalledThemeIds(getInstalledThemeIds());
                    }
                  }}
                >
                  {INTERFACE_DESIGNS.map((design) => (
                    <option key={design.id} value={design.id}>
                      {design.name}
                    </option>
                  ))}
                </select>
              </SettingsRow>
              {INTERFACE_DESIGNS.find((design) => design.id === interfaceDesignId)?.description && (
                <div className="settings-row">
                  <p className="settings-row__desc" style={{ margin: 0 }}>
                    {INTERFACE_DESIGNS.find((design) => design.id === interfaceDesignId).description}
                  </p>
                </div>
              )}
            </SettingsPanel>

            <SettingsPanel
              title="Тема"
              description="Здесь только темы из вашей коллекции. Новые можно добавить в разделе «Обзор»."
            >
              <SettingsRow title="Тема оформления">
                <select
                  className="settings-select"
                  value={themePresetId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    addThemeToLibrary(nextId);
                    setThemePresetId(nextId);
                    persistThemePreset(nextId);
                    setInstalledThemeIds(getInstalledThemeIds());
                  }}
                >
                  {selectableThemePresets.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.name}
                    </option>
                  ))}
                </select>
              </SettingsRow>
              {selectableThemePresets.find((preset) => preset.id === themePresetId)?.description && (
                <div className="settings-row">
                  <p className="settings-row__desc" style={{ margin: 0 }}>
                    {selectableThemePresets.find((preset) => preset.id === themePresetId).description}
                  </p>
                </div>
              )}
              <SettingsRow
                title="Каталог тем"
                description="Откройте обзор, чтобы найти и добавить новые темы в коллекцию."
              >
                <button
                  type="button"
                  className="settings-btn settings-btn--primary"
                  onClick={() => {
                    openDiscovery({ tab: 'themes' });
                    onClose();
                  }}
                >
                  Открыть обзор
                </button>
              </SettingsRow>
            </SettingsPanel>

            <SettingsPanel
              title="Цвета интерфейса"
              description="Тонкая настройка отдельных цветов элементов. Откроется отдельное окно."
            >
              <SettingsRow
                title="Редактор цветов"
                description="Палитра, градиенты и сброс к значениям по умолчанию."
              >
                <button
                  type="button"
                  className="settings-btn settings-btn--primary"
                  onClick={openThemeColorsWindow}
                >
                  Открыть
                </button>
              </SettingsRow>
            </SettingsPanel>

            <SettingsPanel
              title="Фон и прозрачность"
              description="Своё фоновое изображение и полупрозрачные панели интерфейса поверх него."
            >
              <FrostedGlassSettingsSection />
            </SettingsPanel>

            {isDesktopApp() && (
              <SettingsPanel
                title="Зимнее оформление"
                description="Пиксельный снег поверх окна приложения с 1 декабря до конца февраля."
              >
                <SettingsToggle
                  id="settings-snow"
                  checked={snowEnabled}
                  onChange={() => {
                    const next = !snowEnabled;
                    setSnowEnabledState(next);
                    setSnowEnabled(next);
                  }}
                  label="Снег"
                  description="Снежинки падают поверх окна, клики проходят сквозь них."
                />
              </SettingsPanel>
            )}

            {isElectron && (
              <SettingsPanel
                title="Оверлей звонка"
                description="Компактная панель участников, когда приложение свёрнуто или в фоне."
              >
                <SettingsToggle
                  id="settings-active-call-overlay"
                  checked={activeCallOverlayEnabled}
                  onChange={() => setActiveCallOverlayEnabledState((prev) => !prev)}
                  label="Панель участников звонка"
                  description="Аватар, ник, индикаторы микрофона и наушников."
                />
                <div className="settings-row settings-row--stacked">
                  <div className="settings-row__info">
                    <span className="settings-row__title">Позиция на экране</span>
                    <p className="settings-row__desc">
                      Выберите место — нажмите или перетащите маркер по схеме.
                    </p>
                  </div>
                  <div className="settings-row__control settings-row__control--wide">
                    <ActiveCallOverlayPositionPicker
                      coords={activeCallOverlayCoords}
                      onChange={setActiveCallOverlayCoordsState}
                      disabled={!activeCallOverlayEnabled}
                    />
                  </div>
                </div>
              </SettingsPanel>
            )}
          </>
        );

      case 'notifications':
        return (
          <SettingsPanel title="Уведомления">
            <SettingsToggle
              id="settings-in-app-notifications"
              checked={inAppNotificationsEnabled}
              onChange={() => setInAppNotificationsEnabledState((prev) => !prev)}
              label="Уведомления в приложении"
              description="Всплывающие карточки о новых сообщениях. В десктопе — отдельные окна поверх рабочего стола."
            />
            <SettingsRow
              title="Позиция уведомлений"
              description="Где на экране показывать всплывающие уведомления."
            >
              <select
                className="settings-select"
                value={notificationPosition}
                onChange={(e) => setNotificationPositionState(e.target.value)}
                disabled={!inAppNotificationsEnabled}
              >
                {NOTIFICATION_POSITION_OPTIONS.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </SettingsRow>
            <SettingsToggle
              id="settings-sound-notifications"
              checked={soundNotificationsEnabled}
              onChange={() => setSoundNotificationsEnabledState((prev) => !prev)}
              label="Звук уведомлений"
              description="Звуковой сигнал при новых сообщениях."
              disabled={!inAppNotificationsEnabled}
            />
            <SettingsRow
              title="Громкость уведомлений"
              description="Насколько громко воспроизводить звук нового сообщения."
            >
              <div className="settings-volume-control">
                <SettingsWakeSlider
                  id="settings-notification-sound-volume"
                  ariaLabel="Громкость уведомлений"
                  min={0}
                  max={100}
                  step={1}
                  value={notificationSoundVolume}
                  disabled={!inAppNotificationsEnabled || !soundNotificationsEnabled}
                  onChange={(next) => setNotificationSoundVolumeState(Number(next))}
                />
              </div>
            </SettingsRow>
          </SettingsPanel>
        );

      case 'hotkeys':
        return (
          <SettingsPanel
            title="Горячие клавиши"
            description={
              isElectron
                ? 'В десктоп-приложении сочетания работают глобально, даже когда окно в фоне. Назначенные клавиши (F1 и др.) продолжают работать в играх и других программах.'
                : undefined
            }
          >
              {renderHotkeyRow(
                'toggleMic',
                <Mic className="settings-row__title-icon" fontSize="small" />,
                'Переключить микрофон',
                'Включение и выключение микрофона'
              )}
              {renderHotkeyRow(
                'toggleAudio',
                <Headset className="settings-row__title-icon" fontSize="small" />,
                'Переключить наушники',
                'Включение и выключение звука в наушниках'
              )}
              {isElectron &&
                renderHotkeyRow(
                  'toggleSoundpadPanel',
                  <GraphicEq className="settings-row__title-icon" fontSize="small" />,
                  'Панель саундпада',
                  'Открыть или закрыть окно с кнопками звуков'
                )}
              <SettingsRow
                title="Сбросить горячие клавиши"
                description={
                  isElectron ? 'Вернуть F1, F2 и F3 по умолчанию' : 'Вернуть F1 и F2 по умолчанию'
                }
                icon={<RestartAlt className="settings-row__title-icon" fontSize="small" />}
              >
                <button className="settings-btn settings-btn--danger" type="button" onClick={handleHotkeyReset}>
                  Сбросить
                </button>
              </SettingsRow>
          </SettingsPanel>
        );

      case 'developers':
        return (
          <SettingsPanel
            title="Developer Portal"
            description="Создавайте ботов с HTTP API (как Telegram) и устанавливайте их на серверы (как Discord)."
          >
            <BotDeveloperPanel />
          </SettingsPanel>
        );

      default:
        return null;
    }
  };

  if (!isOpen) return null;

  return (
    <div className="settings-modal" role="dialog" aria-modal="true" aria-label="Настройки">
      <button type="button" className="settings-modal__backdrop" onClick={onClose} aria-label="Закрыть" />
      <div className="settings-modal__shell" onClick={(e) => e.stopPropagation()}>
        <aside className="settings-modal__sidebar">
          <div className="settings-modal__sidebar-head">
            <h2>Настройки</h2>
          </div>
          <nav className="settings-modal__nav" aria-label="Разделы настроек">
            {tabs.map((tab) => {
              const TabIcon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  className={`settings-modal__tab${
                    activeTab === tab.id ? ' settings-modal__tab--active' : ''
                  }`}
                  onClick={() => setActiveTab(tab.id)}
                >
                  <TabIcon />
                  {tab.label}
                </button>
              );
            })}
          </nav>
          <div className="settings-modal__sidebar-foot">
            <div className="settings-modal__user">
              <div className="settings-modal__user-avatar">
                {visibleName.charAt(0).toUpperCase()}
              </div>
              <div className="settings-modal__user-meta">
                <div className="settings-modal__user-name">{visibleName}</div>
                <div className="settings-modal__user-login">@{username}</div>
                <div className="settings-modal__user-hint">ESC — закрыть</div>
              </div>
            </div>
          </div>
        </aside>

        <main className="settings-modal__main">
          <header className="settings-modal__page-header">
            <h1>{activeTabMeta?.label || 'Настройки'}</h1>
            <button type="button" className="settings-modal__close" onClick={onClose} aria-label="Закрыть">
              <CloseIcon fontSize="small" />
            </button>
          </header>
          <div className="settings-modal__content">{renderTabContent()}</div>
        </main>
      </div>
    </div>
  );
};

export default SettingsModal;
