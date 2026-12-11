import React, { useRef, useMemo, useState, useEffect, useCallback } from 'react';
import { clearVideoFit, fitVideoInBox } from '../../../lib/utils/videoFullscreen';
import { useCallStore } from '../../../lib/stores/callStore';
import {
  findChannelParticipant,
  getParticipantIsDeafened,
  getParticipantIsMuted,
  getParticipantIsServerDeafened,
  getParticipantIsServerMuted,
  getParticipantIsSpeaking,
  useActiveVoiceChannelParticipantList,
  useParticipantGlobalAudioStates,
  useParticipantMuteStates,
  useParticipantSpeakingStates,
} from '../../../lib/hooks/useParticipantSpeakingStates';
import {
  selectActiveServerDeafened,
  selectActiveServerMuted,
} from '../../../lib/voice/serverVoiceModerationState';
import SettingsIcon from '@mui/icons-material/Settings';
import MicOffIcon from '@mui/icons-material/MicOff';
import MicIcon from '@mui/icons-material/Mic';
import HeadsetOffIcon from '@mui/icons-material/HeadsetOff';
import GavelIcon from '@mui/icons-material/Gavel';
import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import VolumeOffIcon from '@mui/icons-material/VolumeOff';
import FullscreenIcon from '@mui/icons-material/Fullscreen';
import FullscreenExitIcon from '@mui/icons-material/FullscreenExit';
import { useVoiceParticipantModeration } from '../../molecules/VoiceParticipantModerationMenu';
import UserAvatar from '../UserAvatar/UserAvatar';
import CometDial from '../CometDial/CometDial';
import WakeSlider from '../WakeSlider/WakeSlider';
import { resolveAvatarDecorationUrl } from '../../../lib/utils/avatarDecorationHelpers';
import { colorsMatchForTileAvatarOutline } from '../../../lib/utils/colorMatchHelpers';
import './VideoCallGrid.css';

/** Максимум участников на одной странице сетки по умолчанию (есть CSS для 1–9) */
const DEFAULT_GRID_PAGE_SIZE = 9;

// Компонент для управления video элементом
const VideoElement = React.memo(({ stream, participantId, isLocal = false }) => {
  const videoRef = useRef(null);
  
  useEffect(() => {
    const videoElement = videoRef.current;
    if (!videoElement) return;
    
    if (stream) {
      console.log('🎥 VideoElement: Setting stream for participant:', participantId, 'isLocal:', isLocal);
      videoElement.srcObject = stream;
      videoElement.play().catch(error => {
        if (error.name !== 'AbortError') {
          console.warn('Camera video play error:', error);
        }
      });
    } else {
      // Очищаем srcObject когда stream null
      console.log('🎥 VideoElement: Clearing stream for participant:', participantId);
      videoElement.srcObject = null;
    }
    
    // Cleanup при размонтировании или изменении stream
    return () => {
      if (videoElement) {
        videoElement.srcObject = null;
      }
    };
  }, [stream, participantId, isLocal]);
  
  // Не рендерим видео если нет потока или он неактивен
  if (!stream || !stream.active) {
    return null;
  }
  
  return (
    <video
      ref={videoRef}
      className={`tile-video ${isLocal ? 'tile-video-mirrored' : ''}`}
      autoPlay
      muted
      playsInline
    />
  );
});

// Мемоизированный компонент для демонстрации экрана
const ScreenShareElement = React.memo(({ stream, participantId }) => {
  const videoRef = useRef(null);
  
  useEffect(() => {
    const videoElement = videoRef.current;
    if (!videoElement) return;
    
    if (stream && stream.active) {
      console.log('🖥️ ScreenShareElement: Setting stream for participant:', participantId);
      videoElement.srcObject = stream;
      videoElement.play().catch(error => {
        if (error.name !== 'AbortError') {
          console.warn('Screen share video play error:', error);
        }
      });
    } else {
      console.log('🖥️ ScreenShareElement: Clearing stream for participant:', participantId);
      videoElement.srcObject = null;
    }
    
    const fit = () => fitVideoInBox(videoElement, videoElement.parentElement);
    fit();
    videoElement.addEventListener('loadedmetadata', fit);
    videoElement.addEventListener('resize', fit);
    const observer = new ResizeObserver(fit);
    if (videoElement.parentElement) observer.observe(videoElement.parentElement);

    return () => {
      videoElement.removeEventListener('loadedmetadata', fit);
      videoElement.removeEventListener('resize', fit);
      observer.disconnect();
      clearVideoFit(videoElement);
      videoElement.srcObject = null;
    };
  }, [stream, participantId]);
  
  // Не рендерим если нет активного потока
  if (!stream || !stream.active) {
    return null;
  }
  
  return (
    <video
      ref={videoRef}
      className="tile-video"
      autoPlay
      muted
      playsInline
    />
  );
});

const PIP_DEFAULT_POSITION = { right: 24, bottom: 80 };

const PIP_DRAG_THRESHOLD_PX = 6;

const ScreenShareCameraPip = React.memo(({
  stream,
  participantId,
  isLocal,
  position,
  onPositionChange,
  onDragStart,
  onDragEnd,
}) => {
  const pipRef = useRef(null);
  const dragStateRef = useRef(null);
  const pos = position ?? PIP_DEFAULT_POSITION;

  const handlePointerDown = useCallback((event) => {
    event.preventDefault();
    event.stopPropagation();
    const pip = pipRef.current;
    if (!pip) return;

    const rect = pip.getBoundingClientRect();
    const parentRect = pip.offsetParent?.getBoundingClientRect();
    if (!parentRect) return;

    dragStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originRight: pos.right,
      originBottom: pos.bottom,
      parentWidth: parentRect.width,
      parentHeight: parentRect.height,
      pipWidth: rect.width,
      pipHeight: rect.height,
      isDragging: false,
    };
    pip.setPointerCapture(event.pointerId);
  }, [pos.bottom, pos.right]);

  const handlePointerMove = useCallback((event) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;

    if (!drag.isDragging) {
      if (Math.hypot(dx, dy) < PIP_DRAG_THRESHOLD_PX) return;
      drag.isDragging = true;
      onDragStart?.();
    }

    const right = Math.max(
      8,
      Math.min(drag.parentWidth - drag.pipWidth - 8, drag.originRight - dx)
    );
    const bottom = Math.max(
      56,
      Math.min(drag.parentHeight - drag.pipHeight - 8, drag.originBottom - dy)
    );
    onPositionChange?.({ right, bottom });
  }, [onDragStart, onPositionChange]);

  const endDrag = useCallback((event) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    const wasDragging = drag.isDragging;
    dragStateRef.current = null;
    pipRef.current?.releasePointerCapture(event.pointerId);

    if (wasDragging) {
      event.preventDefault();
      event.stopPropagation();
      onDragEnd?.();
    }
  }, [onDragEnd]);

  return (
    <div
      ref={pipRef}
      className="screen-share-camera-pip"
      style={{ right: `${pos.right}px`, bottom: `${pos.bottom}px` }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <VideoElement
        stream={stream}
        participantId={participantId}
        isLocal={isLocal}
      />
    </div>
  );
});

const VideoCallGrid = ({
  participants = [], 
  onParticipantClick,
  className = '',
  userVolumes = new Map(),
  userMutedStates = new Map(),
  showVolumeSliders = new Map(),
  onToggleUserMute,
  onChangeUserVolume,
  onToggleVolumeSlider,
  screenShareVolumes = new Map(),
  screenShareMutedStates = new Map(),
  screenShareAudioUserIds = new Set(),
  onToggleScreenShareMute,
  onChangeScreenShareVolume,
  onToggleScreenShareVolumeSlider,
  screenShareStream = null,
  isScreenSharing = false,
  screenShareParticipant = null,
  remoteScreenShares = new Map(),
  forceGridMode = false,
  hideBottomUsers = false,
  enableAutoFocus = true, // Новый пропс для управления автофокусом
  testMode = false, // Режим тестирования с кнопками добавления/удаления пользователей
  onAddTestParticipant, // Callback для добавления тестового участника
  onRemoveTestParticipant, // Callback для удаления тестового участника
  onFocusedModeChange = null,
  gridPageSize = DEFAULT_GRID_PAGE_SIZE,
  canMuteMembers = false,
  voiceChannelId = null,
  serverId = null,
  currentUserId = null,
}) => {
  const pageSize = Math.max(1, Number(gridPageSize) || DEFAULT_GRID_PAGE_SIZE);
  const bottomGridRef = useRef(null);
  const bottomContainerRef = useRef(null);
  const participantSpeakingStates = useParticipantSpeakingStates();
  const participantMuteStates = useParticipantMuteStates();
  const participantGlobalAudioStates = useParticipantGlobalAudioStates();
  const activeVoiceChannelParticipants = useActiveVoiceChannelParticipantList();
  const localIsMuted = useCallStore((state) => state.isMuted);
  const localIsGlobalAudioMuted = useCallStore((state) => state.isGlobalAudioMuted);
  const localIsServerMuted = useCallStore((state) => selectActiveServerMuted(state, serverId));
  const localIsServerDeafened = useCallStore((state) => selectActiveServerDeafened(state, serverId));
  const { handleParticipantContextMenu, moderationMenu } = useVoiceParticipantModeration({
    channelId: voiceChannelId,
    currentUserId,
    canMuteMembers,
    serverId,
  });

  const getInitials = (name) => {
    if (!name) return '?';
    const words = name.trim().split(' ');
    if (words.length === 1) {
      return name.charAt(0).toUpperCase();
    }
    return (words[0].charAt(0) + words[words.length - 1].charAt(0)).toUpperCase();
  };

  const getAvatarColor = (name) => {
    const colors = [
      '#5865f2', '#3ba55d', '#faa81a', '#ed4245', '#eb459e',
      '#57f287', '#fee75c', '#f26522', '#00d9ff', '#7289da'
    ];
    let hash = 0;
    for (let i = 0; i < name.length; i++) {
      hash = name.charCodeAt(i) + ((hash << 5) - hash);
    }
    return colors[Math.abs(hash) % colors.length];
  };

  // Определяет, является ли banner путём к изображению или цветом
  const isBannerImage = (banner) => {
    if (!banner) return false;
    
    // Если начинается с #, это цвет
    if (banner.startsWith('#')) return false;
    
    // Если содержит расширения изображений, это путь к файлу
    const imageExtensions = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.bmp'];
    const lowerBanner = banner.toLowerCase();
    if (imageExtensions.some(ext => lowerBanner.includes(ext))) return true;
    
    // Если начинается с http://, https://, /uploads/, /api/, это путь
    if (banner.startsWith('http://') || 
        banner.startsWith('https://') || 
        banner.startsWith('/uploads/') || 
        banner.startsWith('/api/') ||
        banner.startsWith('uploads/')) {
      return true;
    }
    
    // Если это валидный hex-цвет (например, #5865f2), это цвет
    const hexColorPattern = /^#[0-9A-Fa-f]{6}$/;
    if (hexColorPattern.test(banner)) return false;
    
    // По умолчанию считаем цветом, если не похоже на путь
    return false;
  };

  // Создаем расширенный список участников, включая демонстрации экрана
  const extendedParticipants = useMemo(() => {
    const screenShareParticipants = [];
    
    // Локальная демонстрация экрана
    if (isScreenSharing && screenShareStream && screenShareParticipant) {
      screenShareParticipants.push({
        id: `screen-share-local-${screenShareParticipant.id}`,
        name: screenShareParticipant.name,
        isScreenShare: true,
        isLocal: true,
        ownerUserId: screenShareParticipant.id,
        stream: screenShareStream
      });
    }
    
    // Удаленные демонстрации экрана
    Array.from(remoteScreenShares.values()).forEach((screenShare) => {
      screenShareParticipants.push({
        id: `screen-share-remote-${screenShare.producerId}`,
        name: screenShare.userName,
        isScreenShare: true,
        isLocal: false,
        ownerUserId: screenShare.userId,
        stream: screenShare.stream,
        producerId: screenShare.producerId
      });
    });
    
    const extended = [...participants, ...screenShareParticipants];
    return extended;
  }, [
    participants, 
    isScreenSharing, 
    screenShareStream, 
    screenShareParticipant, 
    remoteScreenShares
  ]);

  // Локальная логика вместо useVideoCall
  const [focusedParticipantId, setFocusedParticipantId] = useState(null);
  const [currentPage, setCurrentPage] = useState(0);
  const [bottomPage, setBottomPage] = useState(0);
  /** Сколько плиток реально влезает в нижнюю полосу focus-режима */
  const [visibleBottomUsers, setVisibleBottomUsers] = useState(4);
  const [lastVideoParticipants, setLastVideoParticipants] = useState(new Set());
  const [fullscreenScreenShareId, setFullscreenScreenShareId] = useState(null);
  const [fullscreenUiVisible, setFullscreenUiVisible] = useState(false);
  const [isScreenSharePipDragging, setIsScreenSharePipDragging] = useState(false);
  const [screenSharePipPositions, setScreenSharePipPositions] = useState(() => new Map());
  const fullscreenUiTimerRef = useRef(null);

  const clearFullscreenUiTimer = useCallback(() => {
    if (fullscreenUiTimerRef.current) {
      clearTimeout(fullscreenUiTimerRef.current);
      fullscreenUiTimerRef.current = null;
    }
  }, []);

  const scheduleFullscreenUiHide = useCallback(() => {
    clearFullscreenUiTimer();
    fullscreenUiTimerRef.current = setTimeout(() => {
      setFullscreenUiVisible(false);
      fullscreenUiTimerRef.current = null;
    }, 3000);
  }, [clearFullscreenUiTimer]);

  const handleScreenSharePipDragStart = useCallback(() => {
    setIsScreenSharePipDragging(true);
    setFullscreenUiVisible(false);
    clearFullscreenUiTimer();
  }, [clearFullscreenUiTimer]);

  const handleScreenSharePipDragEnd = useCallback(() => {
    setIsScreenSharePipDragging(false);
  }, []);

  const handleFullscreenTileTap = useCallback((participantId, event) => {
    if (fullscreenScreenShareId !== participantId || isScreenSharePipDragging) return;
    if (event.target.closest('.screen-share-camera-pip')) return;

    event.stopPropagation();
    setFullscreenUiVisible((visible) => {
      const nextVisible = !visible;
      if (nextVisible) {
        scheduleFullscreenUiHide();
      } else {
        clearFullscreenUiTimer();
      }
      return nextVisible;
    });
  }, [
    clearFullscreenUiTimer,
    fullscreenScreenShareId,
    isScreenSharePipDragging,
    scheduleFullscreenUiHide,
  ]);

  // Сброс состояния полноэкранного режима при выходе
  useEffect(() => {
    const handler = () => {
      if (!document.fullscreenElement) {
        setFullscreenScreenShareId(null);
        setFullscreenUiVisible(false);
        setIsScreenSharePipDragging(false);
        clearFullscreenUiTimer();
      }
    };
    document.addEventListener('fullscreenchange', handler);
    return () => document.removeEventListener('fullscreenchange', handler);
  }, [clearFullscreenUiTimer]);

  useEffect(() => () => clearFullscreenUiTimer(), [clearFullscreenUiTimer]);

  const isFocusedMode = focusedParticipantId !== null;
  const focusedParticipant = extendedParticipants.find(p => p.id === focusedParticipantId);

  useEffect(() => {
    onFocusedModeChange?.(isFocusedMode && !forceGridMode);
  }, [isFocusedMode, forceGridMode, onFocusedModeChange]);

  const totalPages = extendedParticipants.length <= pageSize
    ? 1
    : Math.ceil(extendedParticipants.length / pageSize);

  const bottomParticipants = useMemo(
    () => extendedParticipants.filter((participant) => participant.id !== focusedParticipantId),
    [extendedParticipants, focusedParticipantId]
  );

  const totalBottomPages = bottomParticipants.length <= visibleBottomUsers
    ? 1
    : Math.ceil(bottomParticipants.length / visibleBottomUsers);

  const currentPageParticipants = useMemo(() => {
    if (extendedParticipants.length <= pageSize) {
      return extendedParticipants;
    }
    const start = currentPage * pageSize;
    return extendedParticipants.slice(start, start + pageSize);
  }, [extendedParticipants, currentPage, pageSize]);

  const currentBottomParticipants = useMemo(() => {
    if (bottomParticipants.length <= visibleBottomUsers) {
      return bottomParticipants;
    }
    const start = bottomPage * visibleBottomUsers;
    return bottomParticipants.slice(start, start + visibleBottomUsers);
  }, [bottomParticipants, bottomPage, visibleBottomUsers]);

  // Стрелки снизу — когда участников больше, чем влезает по ширине контейнера
  useEffect(() => {
    if (!isFocusedMode || hideBottomUsers) {
      return undefined;
    }

    const el = bottomContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') {
      return undefined;
    }

    // DM focus: PIP ~168px; иначе фиксированные 220px как в полосе
    const isDmFocus = Boolean(el.closest?.('.dm-grid-fit'));
    const TILE_WIDTH = isDmFocus ? 168 : 220;
    const GAP = isDmFocus ? 8 : 10;
    const SIDE_RESERVE = 96; // место под стрелки/паддинг

    const updateFit = () => {
      const width = Math.max(0, el.clientWidth - SIDE_RESERVE);
      const fit = Math.max(1, Math.floor((width + GAP) / (TILE_WIDTH + GAP)));
      setVisibleBottomUsers((prev) => (prev === fit ? prev : fit));
    };

    updateFit();
    const observer = new ResizeObserver(updateFit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isFocusedMode, hideBottomUsers, bottomParticipants.length]);

  useEffect(() => {
    setCurrentPage((page) => {
      const maxPage = Math.max(0, totalPages - 1);
      return Math.min(page, maxPage);
    });
  }, [totalPages]);

  useEffect(() => {
    setBottomPage((page) => {
      const maxPage = Math.max(0, totalBottomPages - 1);
      return Math.min(page, maxPage);
    });
  }, [totalBottomPages]);

  const renderTestControls = () => {
    if (!testMode) return null;

    return (
      <div className="test-controls">
        <button
          type="button"
          className="test-btn test-btn-add"
          onClick={onAddTestParticipant}
          title="Добавить тестового участника"
        >
          + Добавить участника ({extendedParticipants.length})
        </button>
        <button
          type="button"
          className="test-btn test-btn-remove"
          onClick={onRemoveTestParticipant}
          disabled={extendedParticipants.length <= 1}
          title="Удалить последнего участника"
        >
          − Удалить участника
        </button>
      </div>
    );
  };
  
  // Действия
  const focusParticipant = useCallback((participantId) => {
    if (focusedParticipantId === participantId) {
      setFocusedParticipantId(null);
      setBottomPage(0);
    } else {
      setFocusedParticipantId(participantId);
      setBottomPage(0);
    }
  }, [focusedParticipantId]);

  const goToPage = (page) => {
    setCurrentPage(page);
  };

  const goToBottomPage = (page) => {
    setBottomPage(page);
  };

  // Автоматический фокус на вебкамеру (только при включении новой)
  useEffect(() => {
    // Проверяем, включен ли автофокус
    if (!enableAutoFocus) {
      console.log('VideoCallGrid: Auto-focus disabled');
      return;
    }

    if (fullscreenScreenShareId !== null) {
      return;
    }
    
    if (!isFocusedMode) {
      // Получаем текущих участников с вебкамерой
      const currentVideoParticipants = new Set(
        extendedParticipants
          .filter(p => p.isVideoEnabled && p.videoStream)
          .map(p => p.id)
      );
      
      // Находим новых участников с вебкамерой (которых не было в предыдущем состоянии)
      const newVideoParticipants = [...currentVideoParticipants].filter(
        id => !lastVideoParticipants.has(id)
      );
      
      if (newVideoParticipants.length > 0) {
        console.log('VideoCallGrid: New video participants detected:', newVideoParticipants);
        
        // Сначала ищем удаленного участника с вебкамерой
        let videoParticipant = extendedParticipants.find(p => 
          p.isVideoEnabled && p.videoStream && !p.isCurrentUser && newVideoParticipants.includes(p.id)
        );
        
        // Если удаленного участника с вебкамерой нет, фокусируемся на текущем пользователе
        if (!videoParticipant) {
          videoParticipant = extendedParticipants.find(p => 
            p.isVideoEnabled && p.videoStream && p.isCurrentUser && newVideoParticipants.includes(p.id)
          );
        }
        
        if (videoParticipant) {
          console.log('VideoCallGrid: Auto-focusing on new video participant:', videoParticipant.id, 'isCurrentUser:', videoParticipant.isCurrentUser);
          focusParticipant(videoParticipant.id);
        }
      }
      
      // Обновляем состояние для следующей проверки
      setLastVideoParticipants(currentVideoParticipants);
    }
  }, [extendedParticipants, isFocusedMode, focusParticipant, lastVideoParticipants, enableAutoFocus, fullscreenScreenShareId]);

  const handleParticipantClick = (participant) => {
    if (fullscreenScreenShareId !== null) {
      return;
    }
    focusParticipant(participant.id);
    onParticipantClick?.(participant);
  };

  const handlePrevPage = () => {
    goToPage(Math.max(0, currentPage - 1));
  };

  const handleNextPage = () => {
    goToPage(Math.min(totalPages - 1, currentPage + 1));
  };

  const handlePrevBottomPage = () => {
    goToBottomPage(Math.max(0, bottomPage - 1));
  };

  const handleNextBottomPage = () => {
    goToBottomPage(Math.min(totalBottomPages - 1, bottomPage + 1));
  };

  const handleScreenShareFullscreen = useCallback((participantId, e) => {
    e?.stopPropagation?.();
    e?.preventDefault?.();
    const tile = e?.currentTarget?.closest?.('.video-tile');
    if (!tile) return;
    if (document.fullscreenElement || fullscreenScreenShareId === participantId) {
      document.exitFullscreen?.();
      setFullscreenScreenShareId(null);
      setFullscreenUiVisible(false);
      clearFullscreenUiTimer();
      return;
    }
    setFullscreenUiVisible(true);
    setFullscreenScreenShareId(participantId);
    const request = tile.requestFullscreen?.();
    request?.catch?.(() => {
      setFullscreenScreenShareId(null);
      setFullscreenUiVisible(false);
    });
  }, [clearFullscreenUiTimer, fullscreenScreenShareId]);

  const renderTileAvatar = (
    participant,
    isSmall,
    { overlay = false, tileBackgroundColor = null, volumeDial = null } = {},
  ) => {
    const avatarSize = isSmall ? 60 : 100;
    const avatarColor = participant.avatarColor || getAvatarColor(participant.name);
    const hasAvatarDecoration = Boolean(resolveAvatarDecorationUrl(participant.avatarDecoration));
    const needsContrastOutline =
      !hasAvatarDecoration &&
      tileBackgroundColor &&
      colorsMatchForTileAvatarOutline(tileBackgroundColor, avatarColor);

    const avatar = (
      <UserAvatar
        username={participant.name || 'U'}
        avatarUrl={participant.avatar}
        avatarColor={avatarColor}
        avatarDecoration={participant.avatarDecoration}
        size={avatarSize}
      />
    );

    // CSS --tile-dial-size задаёт итоговый размер; stroke на ~80% радиуса → dial > avatar+рамка.
    const dialSize = isSmall ? 120 : 180;
    const avatarNode = volumeDial ? (
      <div
        className={`tile-avatar-wrap tile-avatar-wrap--volume-dial${overlay ? ' tile-avatar-wrap--overlay' : ''}${
          needsContrastOutline ? ' tile-avatar-wrap--contrast-outline' : ''
        }`}
      >
        <CometDial
          className="tile-avatar-comet-dial"
          value={volumeDial.value}
          min={0}
          max={100}
          step={1}
          unit="%"
          label="Громкость"
          accent="#ffffff"
          ink="rgba(255, 255, 255, 0.32)"
          size={dialSize}
          sweep={289}
          thickness={7}
          speed={8}
          deadZone={42}
          passthroughCenter
          onChange={volumeDial.onChange}
          onContextMenu={volumeDial.onContextMenu}
        >
          <div className="tile-avatar-volume-center">
            {avatar}
            <span className="tile-avatar-volume-value" aria-hidden="true">
              {volumeDial.value}%
            </span>
          </div>
        </CometDial>
      </div>
    ) : (
      <div
        className={`tile-avatar-wrap${overlay ? ' tile-avatar-wrap--overlay' : ''}${
          needsContrastOutline ? ' tile-avatar-wrap--contrast-outline' : ''
        }`}
      >
        {avatar}
      </div>
    );

    if (overlay) {
      return avatarNode;
    }

    return <div className="tile-avatar-stage">{avatarNode}</div>;
  };

  const resolveOwnerCameraStream = useCallback((screenShareTile) => {
    if (!screenShareTile?.isScreenShare || !screenShareTile.ownerUserId) {
      return null;
    }

    const ownerKey = String(screenShareTile.ownerUserId);
    const owner = extendedParticipants.find((participant) =>
      !participant.isScreenShare
      && (String(participant.id) === ownerKey || String(participant.userId) === ownerKey)
    );

    if (!owner?.isVideoEnabled || !owner?.videoStream?.active) {
      return null;
    }

    return {
      stream: owner.videoStream,
      isLocal: Boolean(owner.isCurrentUser),
    };
  }, [extendedParticipants]);

  const renderParticipantTile = (participant, isSmall = false) => {
    if (participant.musicTile) {
      return (
        <div key={participant.id} className={`video-tile${isSmall ? ' small-tile' : ''}`}>
          {participant.musicTile}
        </div>
      );
    }
    const isFocused = participant.id === focusedParticipantId;
    const channelParticipant = findChannelParticipant(activeVoiceChannelParticipants, participant.id);
    const isMuted = getParticipantIsMuted(
      participantMuteStates,
      participant,
      localIsMuted,
      channelParticipant
    );
    const isDeafened = getParticipantIsDeafened(
      participantGlobalAudioStates,
      participant,
      localIsGlobalAudioMuted,
      channelParticipant
    );
    const isSpeaking = getParticipantIsSpeaking(participantSpeakingStates, participant.id, {
      isMuted,
    });
    const isServerMuted =
      getParticipantIsServerMuted(channelParticipant, {
        isCurrentUser: participant.isCurrentUser,
        localIsServerMuted,
      }) || Boolean(participant.isServerMuted);
    const isServerDeafened =
      getParticipantIsServerDeafened(channelParticipant, {
        isCurrentUser: participant.isCurrentUser,
        localIsServerDeafened,
      }) || Boolean(participant.isServerDeafened);
    const micModerated = Boolean(isMuted && isServerMuted);
    const micSelfMuted = Boolean(isMuted && !isServerMuted);
    const deafModerated = Boolean(isDeafened && isServerDeafened);
    const deafSelf = Boolean(isDeafened && !isServerDeafened);
    const iconSize = isSmall ? 12 : 18;
    const modColor = '#f0b232';
    const isScreenShare = participant.isScreenShare || false;
    const ownerUserId = participant.ownerUserId != null ? String(participant.ownerUserId) : null;
    const hasScreenShareAudio =
      ownerUserId != null
      && typeof screenShareAudioUserIds?.has === 'function'
      && (
        screenShareAudioUserIds.has(ownerUserId)
        || screenShareAudioUserIds.has(String(ownerUserId))
      );
    // Громкость демонстрации — только если в share есть аудиодорожка
    const showScreenShareVolumeControls =
      isScreenShare && !participant.isLocal && ownerUserId != null && hasScreenShareAudio;
    const screenShareSliderKey = ownerUserId != null ? `screen-share-audio-${ownerUserId}` : null;
    const isAudioMuted = isScreenShare
      ? (screenShareMutedStates.get(ownerUserId) || false)
      : (userMutedStates.get(participant.id) || false);
    const volume = isScreenShare
      ? (screenShareVolumes.get(ownerUserId) || 100)
      : (userVolumes.get(participant.id) || 100);
    const showSlider = isScreenShare
      ? (screenShareSliderKey ? showVolumeSliders.get(screenShareSliderKey) || false : false)
      : (showVolumeSliders.get(participant.id) || false);
    const ownerCamera = isScreenShare ? resolveOwnerCameraStream(participant) : null;
    const showCameraPip = Boolean(isScreenShare && ownerCamera?.stream);
    
    const handleVolumeClick = (e) => {
      e.stopPropagation();
      if (isScreenShare) {
        if (showScreenShareVolumeControls && onToggleScreenShareMute) {
          onToggleScreenShareMute(ownerUserId);
        }
        return;
      }
      if (onToggleUserMute) {
        onToggleUserMute(participant.id);
      }
    };

    const handleVolumeRightClick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (isScreenShare) {
        if (showScreenShareVolumeControls && onToggleScreenShareVolumeSlider) {
          onToggleScreenShareVolumeSlider(ownerUserId);
        }
        return;
      }
      if (onToggleVolumeSlider) {
        onToggleVolumeSlider(participant.id);
      }
    };

    const handleSliderChange = (newValue) => {
      if (isScreenShare) {
        if (showScreenShareVolumeControls && onChangeScreenShareVolume) {
          onChangeScreenShareVolume(ownerUserId, newValue);
        }
        return;
      }
      if (onChangeUserVolume) {
        onChangeUserVolume(participant.id, newValue);
      }
    };

    const showsCenteredAvatar =
      !isScreenShare &&
      !(participant.isVideoEnabled && participant.videoStream && participant.videoStream.active);
    // Avatar comet dial — only for participant tiles (not screen share).
    const canShowVolumeDial =
      showSlider && !isScreenShare && !participant.isCurrentUser;
    const volumeDialProps = canShowVolumeDial
      ? {
          value: volume,
          onChange: handleSliderChange,
          onContextMenu: handleVolumeRightClick,
        }
      : null;
    const showScreenShareWakeSlider =
      isScreenShare && showScreenShareVolumeControls && showSlider;

    const volumeControl = (
      <div className={`tile-volume-anchor${showScreenShareWakeSlider ? ' tile-volume-anchor--with-wake' : ''}`}>
        {showScreenShareWakeSlider ? (
          <div
            className="tile-screen-share-wake"
            onClick={(e) => e.stopPropagation()}
            onContextMenu={handleVolumeRightClick}
          >
            <WakeSlider
              className="tile-screen-share-wake-slider"
              orientation="vertical"
              value={volume}
              min={0}
              max={100}
              step={1}
              bars={isSmall ? 14 : 20}
              height={28}
              restHeight={8}
              gap={3}
              fillColor="#ffffff"
              trackColor="rgba(255, 255, 255, 0.28)"
              crestColor="#ffffff"
              showValue={false}
              ariaLabel="Громкость демонстрации экрана"
              onChange={handleSliderChange}
            />
            <span className="tile-screen-share-wake-value" aria-hidden="true">
              {volume}%
            </span>
          </div>
        ) : null}
        <button
          type="button"
          className={`tile-volume-btn ${
            isAudioMuted || volume === 0
              ? 'muted'
              : !isScreenShare && isSpeaking
                ? 'speaking'
                : 'silent'
          }`}
          onClick={handleVolumeClick}
          onContextMenu={handleVolumeRightClick}
          title={
            isScreenShare
              ? 'ЛКМ - мут звука демонстрации, ПКМ - громкость'
              : 'ЛКМ - мут, ПКМ - громкость'
          }
        >
          {isAudioMuted || volume === 0 ? (
            <VolumeOffIcon sx={{ fontSize: isSmall ? 14 : 16 }} />
          ) : (
            <VolumeUpIcon sx={{ fontSize: isSmall ? 14 : 16 }} />
          )}
        </button>
      </div>
    );

    const avatarVolumeOverlay =
      volumeDialProps && !showsCenteredAvatar ? (
        <div className="tile-avatar-volume-layer">
          {renderTileAvatar(participant, isSmall, {
            overlay: true,
            volumeDial: volumeDialProps,
          })}
        </div>
      ) : null;
    
    const onTileContextMenu = canMuteMembers && !participant.isCurrentUser
      ? (event) => handleParticipantContextMenu(event, participant, channelParticipant)
      : undefined;
    const isFullscreenTile = fullscreenScreenShareId === participant.id;
    const showFullscreenChrome = isFullscreenTile && fullscreenUiVisible && !isScreenSharePipDragging;

    return (
      <div
        key={participant.id}
        className={`video-tile ${isScreenShare ? 'screen-share-tile' : ''} ${isFocused ? 'focused-tile' : ''} ${isSmall ? 'small-tile' : ''} ${isSpeaking ? 'speaking' : ''} ${isServerMuted ? 'server-muted' : ''} ${isServerDeafened ? 'server-deafened' : ''}${showFullscreenChrome ? ' screen-share-fullscreen-ui-visible' : ''}${isScreenSharePipDragging && isFullscreenTile ? ' screen-share-pip-dragging' : ''}${canShowVolumeDial ? ' volume-dial-open' : ''}`}
        onClick={() => handleParticipantClick(participant)}
        onContextMenu={onTileContextMenu}
      >
        <div className={`tile-content ${isScreenShare ? 'screen-share-content' : ''}`}>
          {/* Background with avatar, video, or screen share */}
          <div
            className="tile-background"
            onClick={isFullscreenTile ? (event) => handleFullscreenTileTap(participant.id, event) : undefined}
          >
            {isScreenShare && participant.stream && participant.stream.active ? (
              <>
                <ScreenShareElement 
                  stream={participant.stream} 
                  participantId={participant.id}
                />
                {showCameraPip ? (
                  <ScreenShareCameraPip
                    stream={ownerCamera.stream}
                    participantId={`${participant.id}-camera-pip`}
                    isLocal={ownerCamera.isLocal}
                    position={screenSharePipPositions.get(participant.id)}
                    onDragStart={handleScreenSharePipDragStart}
                    onDragEnd={handleScreenSharePipDragEnd}
                    onPositionChange={(nextPosition) => {
                      setScreenSharePipPositions((prev) => {
                        const next = new Map(prev);
                        next.set(participant.id, nextPosition);
                        return next;
                      });
                    }}
                  />
                ) : null}
                {avatarVolumeOverlay}
              </>
            ) : participant.isVideoEnabled && participant.videoStream && participant.videoStream.active ? (
              <>
                <VideoElement 
                  stream={participant.videoStream}
                  participantId={participant.id}
                  isLocal={participant.isCurrentUser || false}
                />
                {avatarVolumeOverlay}
              </>
            ) : participant.banner || participant.avatarColor ? (
              // Если есть баннер или цвет аватара, показываем фон
              (() => {
                const bannerIsImage = isBannerImage(participant.banner);
                const bannerColor = participant.banner && !bannerIsImage ? participant.banner : null;
                const backgroundColor = bannerColor || participant.avatarColor || getAvatarColor(participant.name);
                const isSolidColorTile = !bannerIsImage;

                return (
                  <div style={{ 
                    width: '100%',
                    height: '100%',
                    position: 'relative',
                    backgroundColor: backgroundColor,
                    ...(bannerIsImage && participant.banner ? {
                      backgroundImage: `url(${participant.banner})`,
                      backgroundSize: 'cover',
                      backgroundPosition: 'center'
                    } : {})
                  }}>
                {renderTileAvatar(participant, isSmall, {
                  overlay: true,
                  tileBackgroundColor: isSolidColorTile ? backgroundColor : null,
                  volumeDial: showsCenteredAvatar ? volumeDialProps : null,
                })}
                  </div>
                );
              })()
            ) : (
              renderTileAvatar(participant, isSmall, {
                volumeDial: showsCenteredAvatar ? volumeDialProps : null,
              })
            )}
          </div>

          {/* Bottom overlay with name and status */}
          <div className="tile-bottom-overlay">
            <div className="bottom-info">
              {isScreenShare ? (
                <div className="screen-share-status">
                  <span className="status-indicator screen-share-indicator"></span>
                  <span className="status-text">Демонстрация экрана</span>
                </div>
              ) : (
                <>
                  {micModerated ? (
                    <div className="mic-status server-moderated" title="Микрофон отключён модератором">
                      <MicOffIcon sx={{ fontSize: iconSize, color: modColor }} />
                      <GavelIcon className="tile-mod-badge" sx={{ fontSize: isSmall ? 9 : 10 }} />
                    </div>
                  ) : micSelfMuted || isMuted ? (
                    <div className="mic-status muted" title="Микрофон выключен">
                      <MicOffIcon sx={{ fontSize: iconSize, color: '#ed4245' }} />
                    </div>
                  ) : isSpeaking ? (
                    <div className="mic-status speaking" title="Говорит">
                      <MicIcon sx={{ fontSize: iconSize, color: '#3ba55c' }} />
                    </div>
                  ) : (
                    <div className="mic-status silent" title="Микрофон включён">
                      <MicIcon sx={{ fontSize: iconSize, color: '#B5BAC1' }} />
                    </div>
                  )}
                  {deafModerated ? (
                    <div className="headset-status server-moderated" title="Звук отключён модератором">
                      <HeadsetOffIcon sx={{ fontSize: iconSize, color: modColor }} />
                      <GavelIcon className="tile-mod-badge" sx={{ fontSize: isSmall ? 9 : 10 }} />
                    </div>
                  ) : deafSelf ? (
                    <div className="headset-status muted" title="Звук выключен">
                      <HeadsetOffIcon sx={{ fontSize: iconSize, color: '#ed4245' }} />
                    </div>
                  ) : null}
                </>
              )}
              <span className="participant-name">{participant.name}</span>
            </div>
            
            {/* Volume controls — скрыты для своего тайла (мут только у других участников) */}
            {(isScreenShare || !participant.isCurrentUser) && (
            <div className="tile-volume-controls">
              {isScreenShare ? (
                <>
                  {showScreenShareVolumeControls && volumeControl}
                  <button
                    type="button"
                    className="screen-share-fullscreen-btn"
                    onClick={(e) => handleScreenShareFullscreen(participant.id, e)}
                    title={fullscreenScreenShareId === participant.id ? 'Выйти из полноэкранного режима' : 'Полноэкранный режим'}
                    aria-label={fullscreenScreenShareId === participant.id ? 'Выйти из полноэкранного режима' : 'Полноэкранный режим'}
                  >
                    {fullscreenScreenShareId === participant.id ? (
                      <FullscreenExitIcon sx={{ fontSize: isSmall ? 18 : 20 }} />
                    ) : (
                      <FullscreenIcon sx={{ fontSize: isSmall ? 18 : 20 }} />
                    )}
                  </button>
                </>
              ) : (
                volumeControl
              )}
            </div>
            )}
          </div>
        </div>

        {/* Border for speaking/hover */}
        <div className="tile-border"></div>
      </div>
    );
  };

  // Режим фокусировки (но не принудительная сетка)
  if (isFocusedMode && !forceGridMode) {
    // console.log('Focused mode:', { 
    //   focusedParticipantId, 
    //   focusedParticipant,
    //   isScreenShare: focusedParticipant?.isScreenShare 
    // });
    
    return (
      <>
      <div className={`video-call-container focused-mode ${className}`}>
        {renderTestControls()}
        <div
          className={`focused-view${
            !hideBottomUsers && bottomParticipants.length <= 2 ? ' focused-view--compact-pip' : ''
          }`}
        >
          <div className="focused-user-wrapper">
            {focusedParticipant && renderParticipantTile(focusedParticipant, false)}
          </div>
          
          {!hideBottomUsers && (
            <div
              className={`bottom-users-container${totalBottomPages > 1 ? ' has-pagination' : ''}`}
              ref={bottomContainerRef}
            >
              {totalBottomPages > 1 && (
                <button
                  type="button"
                  className="pagination-arrow pagination-arrow-left"
                  onClick={handlePrevBottomPage}
                  disabled={bottomPage <= 0}
                  aria-label="Предыдущая страница"
                >
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
                    <path d="M15 18L9 12L15 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </button>
              )}

              <div className="bottom-users-grid" ref={bottomGridRef}>
                {currentBottomParticipants.map((participant) => renderParticipantTile(participant, true))}
              </div>

              {totalBottomPages > 1 && (
                <button
                  type="button"
                  className="pagination-arrow pagination-arrow-right"
                  onClick={handleNextBottomPage}
                  disabled={bottomPage >= totalBottomPages - 1}
                  aria-label="Следующая страница"
                >
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
                    <path d="M9 18L15 12L9 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      {moderationMenu}
      </>
    );
  }

  // Обычный режим (сетка)
  return (
    <>
    <div className={`video-call-container ${className}`}>
      {renderTestControls()}

      <div className="video-grid-wrapper">
        {totalPages > 1 && currentPage > 0 && (
          <button 
            className="pagination-arrow pagination-arrow-left" 
            onClick={handlePrevPage}
            aria-label="Предыдущая страница"
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
              <path d="M15 18L9 12L15 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </button>
        )}

        <div className="video-grid" data-user-count={currentPageParticipants.length}>
          {currentPageParticipants.map((participant) => renderParticipantTile(participant, false))}
        </div>

        {totalPages > 1 && currentPage < totalPages - 1 && (
          <button 
            className="pagination-arrow pagination-arrow-right" 
            onClick={handleNextPage}
            aria-label="Следующая страница"
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
              <path d="M9 18L15 12L9 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </button>
        )}
      </div>

    </div>
    {moderationMenu}
    </>
  );
};

// Мемоизированный компонент с кастомной функцией сравнения
const MemoizedVideoCallGrid = React.memo(VideoCallGrid, (prevProps, nextProps) => {
  if (prevProps.testMode !== nextProps.testMode) {
    return false;
  }
  if (prevProps.hideBottomUsers !== nextProps.hideBottomUsers) {
    return false;
  }
  if (prevProps.gridPageSize !== nextProps.gridPageSize) {
    return false;
  }
  if (prevProps.onFocusedModeChange !== nextProps.onFocusedModeChange) {
    return false;
  }

  // Сравниваем только критически важные пропсы
  const criticalProps = [
    'participants',
    'screenShareStream', 
    'isScreenSharing',
    'remoteScreenShares',
    'enableAutoFocus',
    'userVolumes',
    'userMutedStates',
    'showVolumeSliders',
    'screenShareVolumes',
    'screenShareMutedStates',
    'screenShareAudioUserIds',
  ];
  
  for (const prop of criticalProps) {
    if (prevProps[prop] !== nextProps[prop]) {
      // Для объектов и массивов делаем глубокое сравнение
      if (prop === 'participants') {
        if (prevProps.participants.length !== nextProps.participants.length) {
          return false;
        }
        // Сравниваем только ключевые свойства участников
        for (let i = 0; i < prevProps.participants.length; i++) {
          const prev = prevProps.participants[i];
          const next = nextProps.participants[i];
          if (prev.userId !== next.userId || 
              prev.isVideoEnabled !== next.isVideoEnabled ||
              prev.isScreenSharing !== next.isScreenSharing ||
              prev.isMuted !== next.isMuted ||
              prev.isAudioEnabled !== next.isAudioEnabled ||
              prev.isGlobalAudioMuted !== next.isGlobalAudioMuted ||
              prev.isSpeaking !== next.isSpeaking ||
              prev.isServerMuted !== next.isServerMuted ||
              prev.isServerDeafened !== next.isServerDeafened) {
            return false;
          }
        }
      } else if (
        prop === 'remoteScreenShares' ||
        prop === 'userVolumes' ||
        prop === 'userMutedStates' ||
        prop === 'showVolumeSliders' ||
        prop === 'screenShareVolumes' ||
        prop === 'screenShareMutedStates' ||
        prop === 'screenShareAudioUserIds'
      ) {
        // Для всех Map/Set проверяем размер - если изменился, нужен перерендер
        if (prevProps[prop]?.size !== nextProps[prop]?.size) {
          return false;
        }
        // Если размер одинаковый, но это разные объекты Map/Set, тоже перерендериваем
        // (т.к. содержимое могло измениться)
        if (prevProps[prop] !== nextProps[prop]) {
          return false;
        }
      } else if (prop === 'screenShareStream') {
        // Сравниваем только наличие потока, не сам объект
        const prevHasStream = !!prevProps.screenShareStream;
        const nextHasStream = !!nextProps.screenShareStream;
        if (prevHasStream !== nextHasStream) {
          return false;
        }
      } else if (prop === 'isScreenSharing') {
        // Сравниваем только булево значение
        if (prevProps.isScreenSharing !== nextProps.isScreenSharing) {
          return false;
        }
      } else {
        return false;
      }
    }
  }
  
  return true; // Пропсы не изменились, не перерендериваем
});

export default MemoizedVideoCallGrid;
