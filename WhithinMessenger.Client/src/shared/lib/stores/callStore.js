import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import { voiceCallApi, isIntentionalLiveKitDisconnect } from '../../../entities/voice-call/api/voiceCallApi';
import { NoiseSuppressionManager } from '../utils/noiseSuppression';
import { audioNotificationManager } from '../utils/audioNotifications';
import { VoiceActivityDetector, VOICE_ACTIVATION_VAD_OPTIONS } from '../utils/voiceActivityDetector';
import { ConnectionState, DisconnectReason, RoomEvent, Track } from 'livekit-client';
import { userApi } from '../../../entities/user/api/userApi';
import { MEDIA_BASE_URL } from '../constants/apiEndpoints';
import { soundpadInAppMixer, usesInAppSoundpad } from '../soundpad/soundpadInAppMixer';
import { soundpadStorage } from '../soundpad/soundpadStorage';
import {
  applyPannerWorldPosition,
  configureSpatialPanner,
  defaultPositionForIndex,
  ensureSpatialListener,
  DEFAULT_SPATIAL_POSITION,
  clampNormFromCenter,
} from '../utils/spatialAudio';
import {
  disconnectCallMasterOutputBus,
  ensureCallMasterOutputBus,
} from '../utils/callAudioMasterBus';
import {
  applyLiveVoiceCallSettings,
  applyOutputAudioDevice,
  getAudioInputMediaConstraints,
  getEffectiveMicThreshold,
  micThresholdToNoiseGateOpenDb,
} from '../utils/voiceCallAudioSettings';
import {
  applyVoiceActivationTransmission,
  applyVoiceActivationTransmissionFromDetector,
} from '../utils/voiceActivationTransmission';
import { volumeStorage } from '../utils/volumeStorage';
import { selectActiveServerVoiceModeration } from '../voice/serverVoiceModerationState';
import { buildCallOnlyChannelEntry } from '../voice/callOnlyVoiceChannels';
import { participantVolumeStorage } from '../utils/participantVolumeStorage';
import {
  saveScreenShareFps,
  saveScreenShareResolution,
} from '../utils/screenShareResolution';
import voiceChannelService from '../services/voiceChannelService';

function notifyVoiceCallOverlaySync() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('voiceCallOverlaySync'));
}

const SOUNDPAD_TRACK_NAME = 'soundpad';

let voiceJoinSoundSuppressDepth = 0;
let recentlySyncedPeerUserIds = new Set();
let clearRecentlySyncedPeersTimer = null;

const beginVoiceJoinSoundSuppress = () => {
  voiceJoinSoundSuppressDepth += 1;
};

const endVoiceJoinSoundSuppress = () => {
  voiceJoinSoundSuppressDepth = Math.max(0, voiceJoinSoundSuppressDepth - 1);
};

const shouldSuppressPeerJoinSound = () => voiceJoinSoundSuppressDepth > 0;

const rememberExistingPeersForJoinSound = (existingPeers = []) => {
  recentlySyncedPeerUserIds = new Set(
    existingPeers
      .map((peer) => peer?.userId ?? peer?.UserId)
      .filter(Boolean)
      .map((id) => String(id)),
  );

  if (clearRecentlySyncedPeersTimer) {
    clearTimeout(clearRecentlySyncedPeersTimer);
  }

  clearRecentlySyncedPeersTimer = setTimeout(() => {
    recentlySyncedPeerUserIds.clear();
    clearRecentlySyncedPeersTimer = null;
  }, 3000);
};

const isRecentlySyncedPeer = (userId) => {
  if (userId == null) return false;
  return recentlySyncedPeerUserIds.has(String(userId));
};

const resolveParticipantName = (state, userId) => {
  const id = String(userId);
  const inCall = state.participants.find((p) => String(p.userId) === id);
  if (inCall?.name || inCall?.userName) {
    return inCall.name || inCall.userName;
  }
  const roomId = state.currentRoomId;
  if (roomId) {
    const channelList = state.voiceChannelParticipants.get(roomId) || [];
    const inChannel = channelList.find((p) => String(p.userId) === id);
    if (inChannel?.userName) {
      return inChannel.userName;
    }
  }
  return participantVolumeStorage.getVolumeEntry(userId)?.userName || null;
};

const getParticipantPlaybackGain = (state, userId) => {
  if (state.isGlobalAudioMuted) return 0;
  if (state.userMutedStates.get(userId)) return 0;
  return (state.userVolumes.get(userId) || 100) / 100;
};

const getScreenShareAudioKey = (userId) => `screen-share-audio-${String(userId)}`;

const getScreenSharePlaybackVolume = (state, userId) => {
  const normalizedUserId = String(userId);
  if (state.isGlobalAudioMuted) return 0;
  if (state.screenShareMutedStates.get(normalizedUserId)) return 0;
  return (state.screenShareVolumes.get(normalizedUserId) || 100) / 100;
};

const getRemoteSoundpadPlaybackVolume = (state, userId) => {
  const remoteEnabled = soundpadStorage.getConfig().remoteSoundpadEnabled !== false;
  if (!remoteEnabled || state.isGlobalAudioMuted) return 0;
  if (state.userMutedStates.get(userId)) return 0;
  return (state.userVolumes.get(userId) || 100) / 100;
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

export const buildProfilePresentation = (profile) => {
  if (!profile) return null;

  const mediaUrl = (value) => {
    if (!value) return null;
    if (/^(https?:\/\/|\/\/|blob:|data:)/i.test(value)) return value;
    return `${MEDIA_BASE_URL.replace(/\/$/, '')}/${value.replace(/^\//, '')}`;
  };
  const bannerIsImage = isBannerImage(profile.banner);
  const bannerValue = profile.banner
    ? (bannerIsImage ? mediaUrl(profile.banner) : profile.banner)
    : null;

  return {
    avatar: mediaUrl(profile.avatar),
    avatarColor: profile.avatarColor || '#5865f2',
    banner: bannerValue,
    nameplate: profile.nameplate || null,
    avatarDecoration: profile.avatarDecoration || null,
  };
};

const participantHasProfileMedia = (participant) => Boolean(
  participant?.avatar
  || participant?.banner
  || participant?.nameplate
  || participant?.avatarDecoration,
);

const normalizeChannelId = (channelId) => (channelId == null ? '' : String(channelId));

let voiceJoinGeneration = 0;
let desiredVoiceRoom = null;
let recoveryTimer;
const recoverableDisconnects = new Set([
  undefined, DisconnectReason.UNKNOWN_REASON, DisconnectReason.SERVER_SHUTDOWN,
  DisconnectReason.STATE_MISMATCH, DisconnectReason.MIGRATION, DisconnectReason.SIGNAL_CLOSE,
  DisconnectReason.CONNECTION_TIMEOUT, DisconnectReason.MEDIA_FAILURE,
]);
let voiceJoinChain = Promise.resolve();

const bumpVoiceJoinGeneration = () => {
  clearTimeout(recoveryTimer);
  voiceJoinGeneration += 1;
  return voiceJoinGeneration;
};

const isVoiceJoinCurrent = (generation) => generation === voiceJoinGeneration;

const isBenignVoiceJoinError = (error) => {
  const message = error?.message ?? error;
  return isIntentionalLiveKitDisconnect(message);
};

const enqueueVoiceJoin = (task) => {
  const run = () => task();
  const next = voiceJoinChain.then(run, run);
  voiceJoinChain = next.catch(() => {});
  return next;
};

export const isSameVoiceChannel = (left, right) => {
  const leftId = normalizeChannelId(left);
  const rightId = normalizeChannelId(right);
  return leftId !== '' && leftId === rightId;
};

const resolveParticipantUserId = (participant) =>
  participant?.odUserId ?? participant?.userId ?? participant?.id ?? null;

/** Keep tile indicators in sync with sidebar voice-channel participant list. */
const applyVoiceChannelStatesToLiveMaps = (state, channelId, participants, updates = null) => {
  if (normalizeChannelId(state.currentRoomId) !== normalizeChannelId(channelId)) {
    return null;
  }

  const currentUserId = String(state.currentUserId || '');
  const newMuteStates = new Map(state.participantMuteStates);
  const newGlobalAudioStates = new Map(state.participantGlobalAudioStates);
  let changed = false;

  const applyParticipant = (participant, { includeMute = true } = {}) => {
    const userId = String(resolveParticipantUserId(participant) || '');
    if (!userId || userId === currentUserId) return;

    if (includeMute && participant.isMuted !== undefined) {
      const nextMuted = Boolean(participant.isMuted);
      if (newMuteStates.get(userId) !== nextMuted) {
        newMuteStates.set(userId, nextMuted);
        changed = true;
      }
    }

    const deafened =
      participant.isGlobalAudioMuted ?? participant.isAudioDisabled ?? participant.isDeafened;
    if (deafened !== undefined) {
      const nextDeafened = Boolean(deafened);
      if (newGlobalAudioStates.get(userId) !== nextDeafened) {
        newGlobalAudioStates.set(userId, nextDeafened);
        changed = true;
      }
    }
  };

  if (updates && (updates.isMuted !== undefined || updates.isGlobalAudioMuted !== undefined || updates.isAudioDisabled !== undefined || updates.isDeafened !== undefined)) {
    const userId = String(updates.userId || '');
    if (userId && userId !== currentUserId) {
      applyParticipant({ userId, ...updates }, { includeMute: true });
    }
  } else if (Array.isArray(participants)) {
    // Bulk channel list can lag behind socket mute events — don't overwrite live mute map.
    participants.forEach((participant) => applyParticipant(participant, { includeMute: false }));
  }

  if (!changed) return null;
  return {
    participantMuteStates: newMuteStates,
    participantGlobalAudioStates: newGlobalAudioStates,
  };
};

/** Sync speaking ring in sidebar for channels the user is not connected to. */
const syncObserverSpeakingStates = (state, channelId, participantsOrUpdate) => {
  if (normalizeChannelId(state.currentRoomId) === normalizeChannelId(channelId)) {
    return null;
  }

  const newSpeakingStates = new Map(state.participantSpeakingStates);
  let changed = false;

  const applySpeaking = (participant) => {
    const userId = String(resolveParticipantUserId(participant) || '');
    if (!userId || participant.isSpeaking === undefined) return;
    const nextSpeaking = Boolean(participant.isSpeaking);
    if (newSpeakingStates.get(userId) !== nextSpeaking) {
      newSpeakingStates.set(userId, nextSpeaking);
      changed = true;
    }
  };

  if (Array.isArray(participantsOrUpdate)) {
    participantsOrUpdate.forEach(applySpeaking);
  } else if (participantsOrUpdate) {
    applySpeaking(participantsOrUpdate);
  }

  return changed ? { participantSpeakingStates: newSpeakingStates } : null;
};

const getMixedPublishTrack = () =>
  soundpadInAppMixer.getMixedStream()?.getAudioTracks()[0] ?? null;

const getMicStreamForSoundpadMixer = (state, noiseSuppressed) => {
  if (noiseSuppressed && state.noiseSuppressionManager) {
    return state.noiseSuppressionManager.getProcessedStream() || state.localStream;
  }
  return state.localStream;
};

const refreshInAppMixedPublishTrack = async (state, noiseSuppressed) => {
  const micStream = getMicStreamForSoundpadMixer(state, noiseSuppressed);
  if (!micStream) {
    return getMixedPublishTrack();
  }
  await soundpadInAppMixer.attachMicStream(micStream);
  applyVoiceActivationTransmissionFromDetector(state);
  return getMixedPublishTrack();
};

const unpublishLegacySoundpadTracks = async (localParticipant) => {
  if (!localParticipant) return;

  const legacyPublications = Array.from(localParticipant.audioTrackPublications.values()).filter(
    (publication) =>
      publication.trackName === SOUNDPAD_TRACK_NAME || publication.name === SOUNDPAD_TRACK_NAME
  );

  for (const publication of legacyPublications) {
    if (publication.track) {
      try {
        await localParticipant.unpublishTrack(publication.track, true);
      } catch (error) {
        console.warn('Failed to unpublish legacy soundpad track:', error);
      }
    }
  }
};

// ICE серверы для WebRTC
const ICE_SERVERS = [
  { urls: ['stun:213.171.12.49:3478'] },
  { urls: ['stun:stun.l.google.com:19302'] },
  { urls: ['stun:stun1.l.google.com:19302'] },
  {
    urls: ['turn:213.171.12.49:3478?transport=udp'],
    username: 'test',
    credential: 'test123'
  },
  {
    urls: ['turn:213.171.12.49:3478?transport=tcp'],
    username: 'test',
    credential: 'test123'
  }
];

export const useCallStore = create(
  devtools(
    (set, get) => ({
      // Состояние звонка
      isConnected: false,
      isInCall: false,
      currentRoomId: null,
      currentUserId: null,
      currentUserName: null,
      currentCall: null,
      
      // Состояние участников
      participants: [],
      peerIdToUserIdMap: new Map(),
      processedProducers: new Set(),
      
      // Участники всех голосовых каналов (для отображения в списке каналов)
      // Map: channelId -> [{ userId, userName, avatar, avatarColor, isMuted }]
      voiceChannelParticipants: new Map(),
      selfVoiceProfile: null,
      rememberSelfVoiceProfile: (userId, profile) => set({ selfVoiceProfile: { userId: String(userId), profile } }),
      // Голосовые каналы, видимые в сайдбаре только на время звонка (например, приватный канал после переноса)
      callOnlyVoiceChannels: new Map(),
      
      // Отдельные состояния для оптимизации (избегаем перерендера демонстрации экрана)
      participantMuteStates: new Map(), // userId -> isMuted
      participantAudioStates: new Map(), // userId -> isAudioEnabled
      participantGlobalAudioStates: new Map(), // userId -> isGlobalAudioMuted
      participantVideoStates: new Map(), // userId -> isVideoEnabled
      participantSpeakingStates: new Map(), // userId -> isSpeaking (Voice Activity Detection)
      
      // Состояние аудио (загружаем из localStorage)
      isMuted: (() => {
        try {
          const saved = localStorage.getItem('micMuted');
          const value = saved ? JSON.parse(saved) : false;
          console.log('🎤 Loaded mic state from localStorage:', value);
          return value;
        } catch {
          return false;
        }
      })(),
      isAudioEnabled: (() => {
        try {
          const saved = localStorage.getItem('audioMuted');
          const value = saved ? !JSON.parse(saved) : true; // инверсия: audioMuted=true значит isAudioEnabled=false
          console.log('🔊 Loaded audio state from localStorage:', value);
          return value;
        } catch {
          return true;
        }
      })(),
      isGlobalAudioMuted: (() => {
        try {
          const saved = localStorage.getItem('audioMuted');
          const value = saved ? JSON.parse(saved) : false;
          console.log('🎧 Loaded global audio muted state from localStorage:', value);
          return value;
        } catch {
          return false;
        }
      })(),
      serverVoiceModerationByServer: new Map(),
      currentCallServerId: null,
      devicesPreinitialized: false,
      mediaDeviceInfo: {
        hasMicrophone: false,
        hasAudioOutput: false,
        microphonePermission: 'unknown'
      },
      isNoiseSuppressed: false,
      noiseSuppressionMode: 'rnnoise',
      userVolumes: new Map(),
      userMutedStates: new Map(),
      showVolumeSliders: new Map(),
      screenShareVolumes: new Map(),
      screenShareMutedStates: new Map(),
      previousScreenShareVolumes: new Map(),
      screenShareAudioUserIds: new Set(),
      
      // Состояние ошибок
      error: null,
      audioBlocked: false,
      
      // Состояние демонстрации экрана
      isScreenSharing: false,
      isScreenShareTransitioning: false,
      screenShareSessionId: 0,
      screenShareStream: null,
      localScreenTrackId: null,
      localScreenTrackPublishedHandler: null,
      remoteScreenShares: new Map(),
      screenShareCaptureOptions: null,
      screenShareAudioEnabled: false,
      
  // Состояние вебкамеры
  isVideoEnabled: false,
  cameraStream: null, // Отдельный поток для вебкамеры
  cameraStartedWithScreenShare: false,
  localCameraTrackPublishedHandler: null,
  videoProducer: null, // Демонстрации экрана от других пользователей (producerId -> data)
      
      // WebRTC соединения (хранятся глобально)
      device: null,
      sendTransport: null,
      recvTransport: null,
      producers: new Map(),
      consumers: new Map(),
      localStream: null,
      noiseSuppressionManager: null,
      audioContext: null,
      masterOutputGain: null,
      masterOutputCompressor: null,
      gainNodes: new Map(),
      audioElements: new Map(),
      audioSources: new Map(),
      pannerNodes: new Map(),
      soundpadAudioElements: new Map(),
      spatialAudioEnabled: false,
      showSpatialAudioStage: false,
      participantSpatialPositions: new Map(),
      spatialPositionsVersion: 0,
      previousVolumes: new Map(),
      voiceActivityDetectors: new Map(), // userId -> VoiceActivityDetector
      localVoiceActivityDetector: null, // VAD для локального пользователя
      localVadMediaStream: null, // cloned mic track — independent of publish mute
      
      // Флаги состояния
      connecting: false,
      
      // Actions
      setError: (error) => set({ error }),
      clearError: () => set({ error: null }),
      
      setAudioBlocked: (blocked) => set({ audioBlocked: blocked }),

      // Ленивая прединициализация устройств при старте приложения:
      // определяем наличие микрофона/наушников и статус разрешений,
      // но не начинаем захват аудио без явной необходимости.
      preinitializeAudioDevices: async (requestMicrophoneAccess = false) => {
        try {
          if (!navigator?.mediaDevices?.enumerateDevices) {
            set({
              devicesPreinitialized: true,
              mediaDeviceInfo: {
                hasMicrophone: false,
                hasAudioOutput: false,
                microphonePermission: 'unsupported'
              }
            });
            return;
          }

          let microphonePermission = 'unknown';
          if (navigator.permissions?.query) {
            try {
              const permissionStatus = await navigator.permissions.query({ name: 'microphone' });
              microphonePermission = permissionStatus.state || 'unknown';
            } catch {
              microphonePermission = 'unknown';
            }
          }

          if (requestMicrophoneAccess && microphonePermission !== 'granted') {
            try {
              const prewarmStream = await navigator.mediaDevices.getUserMedia({ audio: true });
              prewarmStream.getTracks().forEach(track => track.stop());
              microphonePermission = 'granted';
            } catch {
              // Пользователь мог отклонить доступ — просто фиксируем текущее состояние ниже
            }
          }

          const devices = await navigator.mediaDevices.enumerateDevices();
          const hasMicrophone = devices.some(device => device.kind === 'audioinput');
          const hasAudioOutput = devices.some(device => device.kind === 'audiooutput');

          set({
            devicesPreinitialized: true,
            mediaDeviceInfo: {
              hasMicrophone,
              hasAudioOutput,
              microphonePermission
            }
          });
        } catch (error) {
          console.warn('Failed to preinitialize audio devices:', error);
          set({ devicesPreinitialized: true });
        }
      },
      
      // Voice Activity Detection (VAD) функции
        emitLocalSpeakingToServer: (userId, isSpeaking) => {
          const normalizedUserId = String(userId || '');
          const currentUserId = String(get().currentUserId || '');
          if (normalizedUserId !== currentUserId) return;
          if (voiceCallApi?.socket?.connected) {
            voiceCallApi.socket.emit('speaking', { speaking: isSpeaking });
          }
        },

        updateSpeakingState: (userId, isSpeaking) => {
        const state = get();
        const normalizedUserId = String(userId);
        const currentUserId = String(state.currentUserId || '');

        if (normalizedUserId === currentUserId && state.isMuted && isSpeaking) {
          return;
        }

        if (state.participantSpeakingStates.get(normalizedUserId) === isSpeaking) {
          return;
        }

        set((prevState) => {
          const newSpeakingStates = new Map(prevState.participantSpeakingStates);
          newSpeakingStates.set(normalizedUserId, isSpeaking);

          const roomId = prevState.currentRoomId;
          if (!roomId) {
            return { participantSpeakingStates: newSpeakingStates };
          }

          const key = normalizeChannelId(roomId);
          const newMap = new Map(prevState.voiceChannelParticipants);
          const currentParticipants = newMap.get(key);
          if (!currentParticipants?.length) {
            return { participantSpeakingStates: newSpeakingStates };
          }

          const updatedParticipants = currentParticipants.map((participant) =>
            String(resolveParticipantUserId(participant)) === normalizedUserId
              ? { ...participant, isSpeaking }
              : participant
          );
          newMap.set(key, updatedParticipants);

          return {
            participantSpeakingStates: newSpeakingStates,
            voiceChannelParticipants: newMap,
          };
        });

        get().emitLocalSpeakingToServer(normalizedUserId, isSpeaking);
        notifyVoiceCallOverlaySync();
      },
      
      // Сброс состояния говорения для пользователя
      resetSpeakingState: (userId) => {
        const normalizedUserId = String(userId);
        const state = get();
        if (state.participantSpeakingStates.get(normalizedUserId) === false) {
          return;
        }

        set((prevState) => {
          const newSpeakingStates = new Map(prevState.participantSpeakingStates);
          newSpeakingStates.set(normalizedUserId, false);

          const roomId = prevState.currentRoomId;
          if (!roomId) {
            return { participantSpeakingStates: newSpeakingStates };
          }

          const key = normalizeChannelId(roomId);
          const newMap = new Map(prevState.voiceChannelParticipants);
          const currentParticipants = newMap.get(key);
          if (!currentParticipants?.length) {
            return { participantSpeakingStates: newSpeakingStates };
          }

          const updatedParticipants = currentParticipants.map((participant) =>
            String(resolveParticipantUserId(participant)) === normalizedUserId
              ? { ...participant, isSpeaking: false }
              : participant
          );
          newMap.set(key, updatedParticipants);

          return {
            participantSpeakingStates: newSpeakingStates,
            voiceChannelParticipants: newMap,
          };
        });

        get().emitLocalSpeakingToServer(normalizedUserId, false);
        notifyVoiceCallOverlaySync();
      },
      
      // Управление участниками голосовых каналов (для отображения в списке каналов)
      setVoiceChannelParticipants: (channelId, participants) => {
        const key = normalizeChannelId(channelId);
        set((state) => {
          const newMap = new Map(state.voiceChannelParticipants);
          if (participants && participants.length > 0) {
            newMap.set(key, participants);
          } else {
            newMap.delete(key);
          }
          const liveStatePatch = applyVoiceChannelStatesToLiveMaps(
            state,
            channelId,
            participants
          );
          const observerSpeakingPatch = syncObserverSpeakingStates(state, channelId, participants);
          return {
            voiceChannelParticipants: newMap,
            ...(liveStatePatch || {}),
            ...(observerSpeakingPatch || {}),
          };
        });
      },
      
      addVoiceChannelParticipant: (channelId, participant) => {
        const key = normalizeChannelId(channelId);
        const participantId = resolveParticipantUserId(participant);
        if (!participantId) return;

        set((state) => {
          const newMap = new Map(state.voiceChannelParticipants);
          const currentParticipants = newMap.get(key) || [];
          const existingIndex = currentParticipants.findIndex(
            (p) => String(resolveParticipantUserId(p)) === String(participantId)
          );

          if (existingIndex >= 0) {
            const updatedParticipants = [...currentParticipants];
            updatedParticipants[existingIndex] = {
              ...updatedParticipants[existingIndex],
              ...participant,
              odUserId: participant.odUserId || participant.userId || updatedParticipants[existingIndex].odUserId,
              userId: participant.userId || participant.odUserId || updatedParticipants[existingIndex].userId,
            };
            newMap.set(key, updatedParticipants);
          } else {
            newMap.set(key, [...currentParticipants, participant]);
          }

          return { voiceChannelParticipants: newMap };
        });
      },
      
      removeVoiceChannelParticipant: (channelId, odUserId) => {
        const key = normalizeChannelId(channelId);
        set((state) => {
          const newMap = new Map(state.voiceChannelParticipants);
          const currentParticipants = newMap.get(key) || [];
          const filteredParticipants = currentParticipants.filter(
            (p) => String(resolveParticipantUserId(p)) !== String(odUserId)
          );
          if (filteredParticipants.length > 0) {
            newMap.set(key, filteredParticipants);
          } else {
            newMap.delete(key);
          }
          return { voiceChannelParticipants: newMap };
        });
      },
      
      updateVoiceChannelParticipant: (channelId, odUserId, updates) => {
        const key = normalizeChannelId(channelId);
        set((state) => {
          const newMap = new Map(state.voiceChannelParticipants);
          const currentParticipants = newMap.get(key) || [];
          const updatedParticipants = currentParticipants.map((p) =>
            String(resolveParticipantUserId(p)) === String(odUserId) ? { ...p, ...updates } : p
          );
          newMap.set(key, updatedParticipants);
          const liveStatePatch = applyVoiceChannelStatesToLiveMaps(state, channelId, null, {
            userId: odUserId,
            ...updates,
          });
          const observerSpeakingPatch = syncObserverSpeakingStates(state, channelId, {
            userId: odUserId,
            ...updates,
          });
          return {
            voiceChannelParticipants: newMap,
            ...(liveStatePatch || {}),
            ...(observerSpeakingPatch || {}),
          };
        });
      },

      recoverActiveCall: () => {
        const roomId = desiredVoiceRoom;
        const generation = voiceJoinGeneration;
        const current = () => roomId && isVoiceJoinCurrent(generation) &&
          get().isInCall && isSameVoiceChannel(roomId, get().currentRoomId);
        if (!current() || !voiceCallApi.socket?.connected) return;
        clearTimeout(recoveryTimer);
        return enqueueVoiceJoin(async () => {
          if (!current() || !voiceCallApi.socket?.connected) return;
          try {
            await get().resyncActiveCall(roomId, generation);
          } catch (error) {
            if (!current()) return;
            console.warn('[callStore] Voice recovery failed:', error);
            if (error?.status === 401 || error?.status === 403) {
              await get().handleRoomDisconnected({ roomId, reason: DisconnectReason.JOIN_FAILURE });
            } else {
              recoveryTimer = setTimeout(() => {
                if (current()) get().recoverActiveCall();
              }, 5000);
            }
          }
        });
      },

      handleRoomDisconnected: async (details = {}) => {
        const endedChannelId = normalizeChannelId(details.roomId);
        if (!isSameVoiceChannel(desiredVoiceRoom, endedChannelId) ||
            !isSameVoiceChannel(get().currentRoomId, endedChannelId) || !get().isInCall) return;
        if (isIntentionalLiveKitDisconnect(details.reason)) return;
        if (recoverableDisconnects.has(details.reason)) {
          voiceCallApi.stopLocalScreenShareStream();
          set({
            isScreenSharing: false, screenShareStream: null, localScreenTrackId: null,
            isVideoEnabled: false, cameraStream: null, cameraStartedWithScreenShare: false,
          });
          get().recoverActiveCall();
          return;
        }

        desiredVoiceRoom = null;
        bumpVoiceJoinGeneration();
        console.warn('[callStore] Room disconnected, cleaning local call state:', details);
        try {
          await get()._leaveRoomCore();
        } catch (error) {
          console.error('[callStore] Failed to cleanup after room disconnect:', error);
          set({
            isInCall: false,
            currentRoomId: null,
            currentCall: null,
            currentCallServerId: null,
          });
        } finally {
          notifyVoiceCallOverlaySync();
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('voiceCallEnded', { detail: { channelId: endedChannelId } })
            );
          }
        }
      },
      
      clearVoiceChannelParticipants: (channelId) => {
        const key = normalizeChannelId(channelId);
        set((state) => {
          const newMap = new Map(state.voiceChannelParticipants);
          newMap.delete(key);
          return { voiceChannelParticipants: newMap };
        });
      },

      registerCallOnlyVoiceChannel: (channelId, channelName, placement = {}) => {
        const key = normalizeChannelId(channelId);
        if (!key) return;

        if (!get().currentCallServerId) {
          set((state) => {
            if (!state.callOnlyVoiceChannels.has(key)) return state;
            const map = new Map(state.callOnlyVoiceChannels);
            map.delete(key);
            return { callOnlyVoiceChannels: map };
          });
          return;
        }

        const existing = get().callOnlyVoiceChannels.get(key);
        const resolvedName =
          channelName && channelName !== key
            ? channelName
            : existing?.name && existing.name !== key
              ? existing.name
              : channelName || key;
        set((state) => {
          const map = new Map(state.callOnlyVoiceChannels);
          map.set(
            key,
            buildCallOnlyChannelEntry(key, resolvedName, {
              categoryId: placement.categoryId ?? existing?.categoryId ?? existing?.CategoryId ?? null,
              categoryName: placement.categoryName ?? existing?.categoryName ?? existing?.CategoryName ?? null,
              categoryOrder: placement.categoryOrder ?? existing?.categoryOrder ?? existing?.CategoryOrder ?? null,
              chatOrder: placement.chatOrder ?? existing?.chatOrder ?? existing?.ChatOrder ?? null,
            })
          );
          return { callOnlyVoiceChannels: map };
        });
      },

      clearCallOnlyVoiceChannels: () => set({ callOnlyVoiceChannels: new Map() }),

      // Инициализация VAD для локального пользователя
      initializeLocalVAD: async (stream, audioContext) => {
        const state = get();
        const userId = state.currentUserId;
        
        if (!userId || !stream) return;
        
        // Очищаем старый детектор
        if (state.localVoiceActivityDetector) {
          state.localVoiceActivityDetector.cleanup();
        }
        
        const detector = new VoiceActivityDetector({
          audioContext,
          threshold: getEffectiveMicThreshold(volumeStorage.getMicThreshold()),
          ...VOICE_ACTIVATION_VAD_OPTIONS,
          onSpeakingChange: (isSpeaking) => {
            const currentState = get();
            const localUserId = String(currentState.currentUserId || userId);
            if (currentState.isMuted) {
              if (currentState.participantSpeakingStates.get(localUserId)) {
                get().resetSpeakingState(localUserId);
              }
              return;
            }

            get().updateSpeakingState(localUserId, isSpeaking);
            applyVoiceActivationTransmission(get(), isSpeaking);
          }
        });
        
        await detector.start(stream, audioContext);
        set({ localVoiceActivityDetector: detector });
        // After (re)start, push current speaking once so unmute mid-speech shows the ring.
        if (!get().isMuted && detector.getSpeakingState()) {
          get().updateSpeakingState(String(userId), true);
          applyVoiceActivationTransmission(get(), true);
        }
        console.log('[VAD] Initialized local voice activity detector for user:', userId);
      },
      
      resumeCallAudioIfSuspended: async () => {
        const ctx = get().audioContext;
        if (!ctx || ctx.state === 'closed') return;
        if (ctx.state === 'suspended') {
          try {
            await ctx.resume();
          } catch (_) {
            /* ignore */
          }
        }
      },

      // Сетевой индикатор для удалённых участников (не зависит от rAF при сворачивании).
      initializeSpeakingStateListener: () => {
        if (!voiceCallApi.socket) return;

        voiceCallApi.socket.off('speakingStateChanged');
        voiceCallApi.socket.on('speakingStateChanged', (payload) => {
          const rawUserId = payload?.userId ?? payload?.peerId;
          if (rawUserId == null || rawUserId === '') return;

          const normalizedUserId = String(rawUserId);
          const state = get();
          const currentUserId = String(state.currentUserId || '');

          if (normalizedUserId === currentUserId) return;

          const isMuted = state.participantMuteStates?.get(normalizedUserId) === true;
          if (isMuted && payload?.speaking) return;

          get().updateSpeakingState(normalizedUserId, Boolean(payload?.speaking));
        });

        console.log('[VAD] Remote speaking: local VAD + speakingStateChanged');
      },
      
      // Локальный VAD по входящему MediaStream для каждого удалённого участника
      initializeRemoteVAD: async (userId, stream, audioContext) => {
        if (!userId || !stream || !audioContext) return;

        const previous = get().voiceActivityDetectors.get(userId);
        if (previous) {
          previous.cleanup();
        }
        set((state) => {
          const newDetectors = new Map(state.voiceActivityDetectors);
          newDetectors.delete(userId);
          return { voiceActivityDetectors: newDetectors };
        });

        const detector = new VoiceActivityDetector({
          audioContext,
          threshold: 12,
          holdTime: 250,
          debounceTime: 150,
          onSpeakingChange: (isSpeaking) => {
            const s = get();
            const normalizedUserId = String(userId);
            const isMuted = s.participantMuteStates?.get(normalizedUserId) === true
              || s.participantMuteStates?.get(userId) === true;
            if (isMuted) {
              if (s.participantSpeakingStates.get(normalizedUserId)) {
                s.resetSpeakingState(normalizedUserId);
              }
              return;
            }
            s.updateSpeakingState(normalizedUserId, isSpeaking);
          }
        });

        await detector.start(stream, audioContext);
        set((state) => {
          const newDetectors = new Map(state.voiceActivityDetectors);
          newDetectors.set(userId, detector);
          return { voiceActivityDetectors: newDetectors };
        });
        console.log('[VAD] Remote voice activity detector started for', userId);
      },
      
      // Очистка VAD для участника
      cleanupVAD: (userId) => {
        const state = get();
        
        const detector = state.voiceActivityDetectors.get(userId);
        if (detector) {
          detector.cleanup();
          const newDetectors = new Map(state.voiceActivityDetectors);
          newDetectors.delete(userId);
          
          const newSpeakingStates = new Map(state.participantSpeakingStates);
          newSpeakingStates.delete(userId);
          
          set({ 
            voiceActivityDetectors: newDetectors,
            participantSpeakingStates: newSpeakingStates
          });
          console.log('[VAD] Cleaned up voice activity detector for user:', userId);
        }
      },
      
      // Очистка всех VAD
      cleanupAllVAD: () => {
        const state = get();
        
        if (state.localVoiceActivityDetector) {
          state.localVoiceActivityDetector.cleanup();
        }
        
        for (const detector of state.voiceActivityDetectors.values()) {
          detector.cleanup();
        }

        const vadStream = state.localVadMediaStream;
        if (vadStream) {
          vadStream.getTracks().forEach((track) => {
            try {
              track.stop();
            } catch (_) {
              /* ignore */
            }
          });
        }
        
        set({
          localVoiceActivityDetector: null,
          localVadMediaStream: null,
          voiceActivityDetectors: new Map(),
          participantSpeakingStates: new Map()
        });
        console.log('[VAD] Cleaned up all voice activity detectors');
      },
      
      // Инициализация звонка
      initializeCall: async (userId, userName) => {
        const state = get();
        if (state.connecting) {
          console.log('Connection already in progress, skipping');
          return;
        }
        
        set({ connecting: true, currentUserId: userId, currentUserName: userName });
        
        try {
          // Инициализируем звуковой менеджер
          await audioNotificationManager.initialize();
          
          // Очищаем старые обработчики
          voiceCallApi.off('peerJoined');
          voiceCallApi.off('peerLeft');
          voiceCallApi.off('peerMuteStateChanged');
          voiceCallApi.off('peerAudioStateChanged');
          voiceCallApi.off('trackSubscribed');
          voiceCallApi.off('peerVideoStateChanged');
          voiceCallApi.off('newProducer');
          voiceCallApi.off('producerClosed');
          voiceCallApi.off('globalAudioStateChanged');
          voiceCallApi.off('voiceServerDisconnected');
          voiceCallApi.off('voiceServerReconnected');
          voiceCallApi.off('roomDisconnected');
          voiceCallApi.off('roomReconnected');
          
          // Очищаем socket обработчики
          if (voiceCallApi.socket) {
            voiceCallApi.socket.off('globalAudioState');
            voiceCallApi.socket.off('globalMuteState');
          }
          
          await voiceCallApi.connect(userId, userName);

          voiceCallApi.on('voiceServerDisconnected', () => {
            set({ isConnected: false });
          });
          voiceCallApi.on('voiceServerReconnected', () => {
            set({ isConnected: true });
            get().recoverActiveCall();
          });
          voiceCallApi.on('roomReconnected', () => get().recoverActiveCall());

          voiceCallApi.on('roomDisconnected', async (details) => {
            await get().handleRoomDisconnected(details);
          });
          
          // Устанавливаем isConnected сразу после успешного подключения
          set({ isConnected: true });
          
          // Регистрируем обработчики событий
          voiceCallApi.on('peerJoined', async (peerData) => {
            console.log('Peer joined:', peerData);
            const activeRoomId = normalizeChannelId(get().currentRoomId);
            const apiRoomId = normalizeChannelId(voiceCallApi.roomId);
            if (activeRoomId && apiRoomId && activeRoomId !== apiRoomId) {
              console.log('[callStore] peerJoined ignored: room mismatch', { activeRoomId, apiRoomId });
              return;
            }

            const socketId = peerData.peerId || peerData.id;
            const peerUserId = peerData.userId;
            const participantAlreadyPresent = peerUserId != null
              && get().participants.some((participant) => String(participant.userId) === String(peerUserId));

            const currentUserId = get().currentUserId;
            const isSelf = currentUserId != null && String(peerUserId) === String(currentUserId);
            const shouldPlayJoinSound = !participantAlreadyPresent
              && !shouldSuppressPeerJoinSound()
              && !isSelf
              && peerUserId != null
              && !isRecentlySyncedPeer(peerUserId);

            if (shouldPlayJoinSound) {
              audioNotificationManager.playUserJoinedSound({
                dedupeKey: `peer:${peerUserId}`,
              }).catch((error) => {
                console.warn('Failed to play user joined sound:', error);
              });
            }
            
            // Обновляем маппинг peerId -> userId
            if (socketId && peerUserId) {
              const newMap = new Map(get().peerIdToUserIdMap);
              newMap.set(socketId, peerUserId);
              set({ peerIdToUserIdMap: newMap });
              console.log('[VAD] peerJoined: Added mapping', { socketId, userId: peerUserId });
            } else {
              console.warn('[VAD] peerJoined: Missing socketId or userId', { socketId, userId: peerUserId, peerData });
            }
            
            // Обновляем participantGlobalAudioStates для реактивности UI
            set((state) => {
              const newGlobalAudioStates = new Map(state.participantGlobalAudioStates);
              if (peerData.isGlobalAudioMuted !== undefined) {
                newGlobalAudioStates.set(peerData.userId, peerData.isGlobalAudioMuted);
                console.log('Updated participantGlobalAudioStates for user:', peerData.userId, 'isGlobalAudioMuted:', peerData.isGlobalAudioMuted);
              }
              return { participantGlobalAudioStates: newGlobalAudioStates };
            });
            
            // Загружаем профиль участника
            let profileData = null;
            try {
              const profile = await userApi.getProfile(peerData.userId);
              profileData = buildProfilePresentation(profile);
            } catch (error) {
              console.warn('Failed to load profile for participant:', peerData.userId, error);
            }
            
            set((state) => ({
              participants: [...state.participants.filter(p => p.userId !== peerData.userId), {
                userId: peerData.userId,
                peerId: socketId,
                name: peerData.name,
                isMuted: peerData.isMuted || false,
                isAudioEnabled: peerData.isAudioEnabled !== undefined ? peerData.isAudioEnabled : true,
                isGlobalAudioMuted: peerData.isGlobalAudioMuted || false,
                isServerMuted: Boolean(peerData.isServerMuted),
                isServerDeafened: Boolean(peerData.isServerDeafened),
                isSpeaking: false,
                avatar: profileData?.avatar || null,
                avatarColor: profileData?.avatarColor || '#5865f2',
                banner: profileData?.banner || null,
                nameplate: profileData?.nameplate || null,
                avatarDecoration: profileData?.avatarDecoration || null,
              }]
            }));

            // Добавляем участника в voiceChannelParticipants
            const currentRoomId = get().currentRoomId;
            if (currentRoomId) {
              get().addVoiceChannelParticipant(currentRoomId, {
                odUserId: peerData.userId,
                userId: peerData.userId,
                userName: peerData.name || peerData.userName,
                isMuted: peerData.isMuted || false,
                isGlobalAudioMuted: peerData.isGlobalAudioMuted || false,
                isServerMuted: Boolean(peerData.isServerMuted),
                isServerDeafened: Boolean(peerData.isServerDeafened),
                isAudioDisabled: peerData.isGlobalAudioMuted || false,
                isDeafened: peerData.isGlobalAudioMuted || false,
                avatar: profileData?.avatar || null,
                avatarColor: profileData?.avatarColor || '#5865f2',
                nameplate: profileData?.nameplate || null,
                avatarDecoration: profileData?.avatarDecoration || null,
              });
              console.log('📢 Added peer to voice channel participants:', peerData.userId);
            }

            get().ensureParticipantSpatialPosition(peerUserId);
          });

          voiceCallApi.on('peerLeft', (peerData) => {
            console.log('Peer left:', peerData);
            const activeRoomId = normalizeChannelId(get().currentRoomId);
            const apiRoomId = normalizeChannelId(voiceCallApi.roomId);
            if (activeRoomId && apiRoomId && activeRoomId !== apiRoomId) {
              console.log('[callStore] peerLeft ignored: room mismatch', { activeRoomId, apiRoomId });
              return;
            }

            const socketId = peerData.peerId || peerData.id;
            const userId =
              peerData.userId ||
              peerData.peerId ||
              peerData.id ||
              get().peerIdToUserIdMap.get(socketId);
            
            if (userId) {
              // Очищаем audio element
              const audioElement = get().audioElements.get(userId);
              if (audioElement) {
                audioElement.pause();
                audioElement.srcObject = null;
                if (audioElement.parentNode) {
                  audioElement.parentNode.removeChild(audioElement);
                }
              }

              const soundpadAudioElement = get().soundpadAudioElements.get(userId);
              if (soundpadAudioElement) {
                soundpadAudioElement.pause();
                soundpadAudioElement.srcObject = null;
                if (soundpadAudioElement.parentNode) {
                  soundpadAudioElement.parentNode.removeChild(soundpadAudioElement);
                }
              }

              const audioSource = get().audioSources.get(userId);
              if (audioSource) {
                try {
                  audioSource.disconnect();
                } catch (e) {
                  console.warn('Error disconnecting audio source:', e);
                }
              }

              const pannerNode = get().pannerNodes.get(userId);
              if (pannerNode) {
                try {
                  pannerNode.disconnect();
                } catch (e) {
                  console.warn('Error disconnecting panner node:', e);
                }
              }
              
              // Очищаем gain node
              const gainNode = get().gainNodes.get(userId);
              if (gainNode) {
                try {
                  gainNode.disconnect();
                } catch (e) {
                  console.warn('Error disconnecting gain node:', e);
                }
              }
              
              // Очищаем Voice Activity Detector для этого пользователя
              get().cleanupVAD(userId);
              
              // Очищаем состояния
              set((state) => {
                const normalizedUserId = String(userId);
                const screenShareAudioKey = getScreenShareAudioKey(normalizedUserId);
                const screenShareAudioElement = state.audioElements.get(screenShareAudioKey);
                if (screenShareAudioElement) {
                  try {
                    screenShareAudioElement.pause();
                    screenShareAudioElement.srcObject = null;
                    if (screenShareAudioElement.parentNode) {
                      screenShareAudioElement.parentNode.removeChild(screenShareAudioElement);
                    }
                  } catch (e) {
                    console.warn('Error cleaning screen share audio on peer left:', e);
                  }
                }

                const newUserVolumes = new Map(state.userVolumes);
                const newUserMutedStates = new Map(state.userMutedStates);
                const newShowVolumeSliders = new Map(state.showVolumeSliders);
                const newScreenShareVolumes = new Map(state.screenShareVolumes);
                const newScreenShareMutedStates = new Map(state.screenShareMutedStates);
                const newPreviousScreenShareVolumes = new Map(state.previousScreenShareVolumes);
                const newScreenShareAudioUserIds = new Set(state.screenShareAudioUserIds);
                const newGainNodes = new Map(state.gainNodes);
                const newAudioElements = new Map(state.audioElements);
                const newSoundpadAudioElements = new Map(state.soundpadAudioElements);
                const newAudioSources = new Map(state.audioSources);
                const newPannerNodes = new Map(state.pannerNodes);
                const newSpatialPositions = new Map(state.participantSpatialPositions);
                const newPreviousVolumes = new Map(state.previousVolumes);
                const newPeerIdToUserIdMap = new Map(state.peerIdToUserIdMap);
                const newRemoteScreenShares = new Map(state.remoteScreenShares);
                
                newUserVolumes.delete(userId);
                newUserMutedStates.delete(userId);
                newShowVolumeSliders.delete(userId);
                newShowVolumeSliders.delete(screenShareAudioKey);
                newScreenShareVolumes.delete(normalizedUserId);
                newScreenShareMutedStates.delete(normalizedUserId);
                newPreviousScreenShareVolumes.delete(normalizedUserId);
                newScreenShareAudioUserIds.delete(normalizedUserId);
                newGainNodes.delete(userId);
                newAudioElements.delete(userId);
                newAudioElements.delete(screenShareAudioKey);
                newSoundpadAudioElements.delete(userId);
                newAudioSources.delete(userId);
                newPannerNodes.delete(userId);
                newSpatialPositions.delete(userId);
                newPreviousVolumes.delete(userId);
                newPeerIdToUserIdMap.delete(socketId);
                for (const [key, value] of newRemoteScreenShares.entries()) {
                  if (String(value.userId) === normalizedUserId) {
                    newRemoteScreenShares.delete(key);
                  }
                }
                
                return {
                  userVolumes: newUserVolumes,
                  userMutedStates: newUserMutedStates,
                  showVolumeSliders: newShowVolumeSliders,
                  screenShareVolumes: newScreenShareVolumes,
                  screenShareMutedStates: newScreenShareMutedStates,
                  previousScreenShareVolumes: newPreviousScreenShareVolumes,
                  screenShareAudioUserIds: newScreenShareAudioUserIds,
                  gainNodes: newGainNodes,
                  audioElements: newAudioElements,
                  soundpadAudioElements: newSoundpadAudioElements,
                  audioSources: newAudioSources,
                  pannerNodes: newPannerNodes,
                  participantSpatialPositions: newSpatialPositions,
                  spatialPositionsVersion: state.spatialPositionsVersion + 1,
                  previousVolumes: newPreviousVolumes,
                  peerIdToUserIdMap: newPeerIdToUserIdMap,
                  remoteScreenShares: newRemoteScreenShares,
                  participants: state.participants.filter(p => p.userId !== userId)
                };
              });
              
              // Удаляем участника из voiceChannelParticipants
              const currentRoomId = get().currentRoomId;
              if (currentRoomId) {
                get().removeVoiceChannelParticipant(currentRoomId, userId);
                console.log('📢 Removed peer from voice channel participants:', userId);
              }
            }

            // Воспроизводим звук отключения пользователя
            audioNotificationManager.playUserLeftSound().catch(error => {
              console.warn('Failed to play user left sound:', error);
            });
          });

          voiceCallApi.on('peerMuteStateChanged', ({ peerId, isMuted, userId: eventUserId }) => {
            const userId = String(
              eventUserId || get().peerIdToUserIdMap.get(peerId) || peerId
            );
            const currentUserId = String(get().currentUserId || '');
            if (currentUserId && userId === currentUserId) {
              return;
            }

            const mutedState = Boolean(isMuted);
            
            if (mutedState) {
              get().resetSpeakingState(userId);
              const remoteVad = get().voiceActivityDetectors.get(userId);
              if (remoteVad?.forceReset) {
                remoteVad.forceReset();
              }
            }

            set((state) => {
              const newMuteStates = new Map(state.participantMuteStates);
              newMuteStates.set(userId, mutedState);
              return {
                participantMuteStates: newMuteStates,
                participants: state.participants.map((p) =>
                  String(p.userId) === userId
                    ? { ...p, isMuted: mutedState, isSpeaking: mutedState ? false : p.isSpeaking }
                    : p
                ),
              };
            });

            const currentRoomId = get().currentRoomId;
            if (currentRoomId) {
              get().updateVoiceChannelParticipant(currentRoomId, userId, { isMuted: mutedState });
            }
            notifyVoiceCallOverlaySync();
          });

          voiceCallApi.on('serverVoiceModerationApplied', (data) => {
            get().applyServerVoiceModeration(data);
          });

          voiceCallApi.on('peerAudioStateChanged', (data) => {
            const { peerId, isAudioEnabled, isEnabled, isGlobalAudioMuted, userId: dataUserId } = data;
            const audioEnabled = isAudioEnabled !== undefined ? isAudioEnabled : isEnabled;
            const userId = String(dataUserId || get().peerIdToUserIdMap.get(peerId) || peerId);
            
            console.log('peerAudioStateChanged received:', { peerId, userId, isAudioEnabled: audioEnabled, isGlobalAudioMuted });
            console.log('Full data received:', data);
            
            // Обновляем отдельные состояния для оптимизации
            set((state) => {
              const newAudioStates = new Map(state.participantAudioStates);
              newAudioStates.set(userId, Boolean(audioEnabled));
              
              const newGlobalAudioStates = new Map(state.participantGlobalAudioStates);
              if (isGlobalAudioMuted !== undefined) {
                newGlobalAudioStates.set(userId, isGlobalAudioMuted);
              }
              
              return {
                participantAudioStates: newAudioStates,
                participantGlobalAudioStates: newGlobalAudioStates
              };
            });
            
            // Обновляем участников только если нужно (для совместимости)
            set((state) => ({
              participants: state.participants.map(p => {
                if (p.userId === userId) {
                  const updated = { ...p, isAudioEnabled: Boolean(audioEnabled) };
                  // Если сервер передает isGlobalAudioMuted, используем его
                  if (isGlobalAudioMuted !== undefined) {
                    updated.isGlobalAudioMuted = isGlobalAudioMuted;
                    console.log('Updated participant with global audio state:', updated);
                  } else {
                    console.log('isGlobalAudioMuted not provided by server, keeping existing state');
                    // Не изменяем isGlobalAudioMuted, если сервер его не передает
                  }
                  return updated;
                }
                return p;
              })
            }));
            
            // Обновляем voiceChannelParticipants
            const currentRoomId = get().currentRoomId;
            if (currentRoomId && isGlobalAudioMuted !== undefined) {
              get().updateVoiceChannelParticipant(currentRoomId, userId, {
                isGlobalAudioMuted,
                isAudioDisabled: isGlobalAudioMuted,
                isDeafened: isGlobalAudioMuted
              });
            }

            notifyVoiceCallOverlaySync();
          });

          // Handle TrackSubscribed events from LiveKit (for callStore)
          voiceCallApi.on('trackSubscribed', async ({ track, publication, participant, userId, mediaType }) => {
            console.log('🔊 callStore: Track subscribed event received:', { 
              trackSid: track?.sid, 
              kind: track?.kind, 
              userId, 
              mediaType,
              hasMediaStreamTrack: !!track?.mediaStreamTrack
            });
            
            // Check if track has mediaStreamTrack
            if (!track.mediaStreamTrack) {
              console.error('callStore: Track has no mediaStreamTrack!', track);
              return;
            }

            if (track.mediaStreamTrack.readyState === 'ended') {
              console.log('🔊 callStore: Ignoring ended track in subscription handler:', track.sid);
              return;
            }
            
            const state = get();
            const targetUserId = userId || participant.identity;
            
            // Handle VIDEO tracks (screen share and camera)
            if (track.kind === 'video') {
              console.log('🎥 callStore: Video track subscribed:', { mediaType, targetUserId });
              
              // Skip own video tracks
              if (targetUserId === state.currentUserId) {
                console.log('🎥 callStore: Skipping own video track');
                return;
              }
              
              const videoStream = new MediaStream([track.mediaStreamTrack]);
              
              if (mediaType === 'screen') {
                // Screen share video
                console.log('🖥️ callStore: Remote screen share detected for user:', targetUserId);
                
                const newRemoteScreenShares = new Map(state.remoteScreenShares);
                // Keep only one active screen share stream per remote user.
                for (const [key, value] of newRemoteScreenShares.entries()) {
                  if (value.userId === targetUserId || value.socketId === participant.identity) {
                    newRemoteScreenShares.delete(key);
                  }
                }
                newRemoteScreenShares.set(track.sid, {
                  stream: videoStream,
                  producerId: track.sid,
                  userId: targetUserId,
                  userName: participant.name || targetUserId,
                  socketId: participant.identity
                });
                
                set({ remoteScreenShares: newRemoteScreenShares });
                console.log('🖥️ callStore: Remote screen share added, total:', newRemoteScreenShares.size);
              } else if (mediaType === 'camera') {
                // Camera video
                console.log('📹 callStore: Remote camera video detected for user:', targetUserId);
                
                // Update participant video states
                set((state) => {
                  const newVideoStates = new Map(state.participantVideoStates);
                  newVideoStates.set(targetUserId, true);
                  return { participantVideoStates: newVideoStates };
                });
                
                // Update participant with video stream
                set((state) => ({
                  participants: state.participants.map(p => 
                    p.userId === targetUserId 
                      ? { ...p, isVideoEnabled: true, videoStream: videoStream }
                      : p
                  )
                }));
                
                console.log('📹 callStore: Participant video updated for:', targetUserId);
              }
              
              return; // Exit after handling video
            }
            
            // Handle AUDIO tracks
            if (mediaType === 'soundpad') {
              if (targetUserId === state.currentUserId) {
                return;
              }

              const playbackVolume = getRemoteSoundpadPlaybackVolume(state, targetUserId);
              const mediaStream = new MediaStream([track.mediaStreamTrack]);
              let audioElement = state.soundpadAudioElements.get(targetUserId);

              if (audioElement) {
                audioElement.srcObject = mediaStream;
                audioElement.volume = playbackVolume;
              } else {
                audioElement = document.createElement('audio');
                audioElement.srcObject = mediaStream;
                audioElement.autoplay = true;
                audioElement.playsInline = true;
                audioElement.controls = false;
                audioElement.style.display = 'none';
                audioElement.volume = playbackVolume;
                document.body.appendChild(audioElement);

                set((currentState) => {
                  const newSoundpadAudioElements = new Map(currentState.soundpadAudioElements);
                  newSoundpadAudioElements.set(targetUserId, audioElement);
                  return { soundpadAudioElements: newSoundpadAudioElements };
                });
              }

              try {
                await audioElement.play();
              } catch (error) {
                console.warn('🔊 callStore: Remote soundpad autoplay blocked:', error);
              }
              return;
            }

            // Screen share audio: separate HTML audio element with per-share volume/mute
            if (mediaType === 'screen') {
              console.log('🔊 callStore: Screen share audio track, creating audio element');
              const normalizedUserId = String(targetUserId);
              const screenShareAudioKey = getScreenShareAudioKey(normalizedUserId);
              const existingElement = state.audioElements.get(screenShareAudioKey);
              if (existingElement) {
                try {
                  existingElement.pause();
                  existingElement.srcObject = null;
                  if (existingElement.parentNode) {
                    existingElement.parentNode.removeChild(existingElement);
                  }
                } catch (e) {
                  console.warn('Error cleaning previous screen share audio element:', e);
                }
              }

              const audioElement = document.createElement('audio');
              audioElement.srcObject = new MediaStream([track.mediaStreamTrack]);
              audioElement.autoplay = true;
              audioElement.playsInline = true;
              audioElement.style.display = 'none';
              document.body.appendChild(audioElement);
              const outputDeviceId = volumeStorage.getOutputDeviceId();
              await applyOutputAudioDevice(outputDeviceId, [audioElement]);

              set((currentState) => {
                const newAudioElements = new Map(currentState.audioElements);
                newAudioElements.set(screenShareAudioKey, audioElement);
                const newScreenShareAudioUserIds = new Set(currentState.screenShareAudioUserIds);
                newScreenShareAudioUserIds.add(normalizedUserId);
                return {
                  audioElements: newAudioElements,
                  screenShareAudioUserIds: newScreenShareAudioUserIds,
                };
              });

              get().applyScreenShareAudioPlayback(normalizedUserId);

              try {
                await audioElement.play();
                console.log('🔊 callStore: Screen share audio playback started');
              } catch (error) {
                console.warn('🔊 callStore: Screen share audio autoplay blocked:', error);
              }
              return;
            }
            
            if (mediaType !== 'microphone') {
              return;
            }

            const mediaStream = new MediaStream([track.mediaStreamTrack]);
            await get().setupParticipantVoiceAudio(targetUserId, mediaStream);
          });

          // Handle video state changes (camera muted/unmuted)
          voiceCallApi.on('peerVideoStateChanged', ({ peerId, isVideoEnabled, userId, track, mediaType }) => {
            console.log('🎥 callStore: peerVideoStateChanged received:', { peerId, isVideoEnabled, userId, mediaType });
            
            const state = get();
            const targetUserId = userId || peerId;
            
            // Skip own video state changes
            if (targetUserId === state.currentUserId) {
              console.log('🎥 callStore: Skipping own video state change');
              return;
            }
            
            if (mediaType === 'camera') {
              // Update participant video states
              set((state) => {
                const newVideoStates = new Map(state.participantVideoStates);
                newVideoStates.set(targetUserId, isVideoEnabled);
                return { participantVideoStates: newVideoStates };
              });
              
              if (isVideoEnabled && track && track.mediaStreamTrack) {
                // Video enabled - update with new stream
                const videoStream = new MediaStream([track.mediaStreamTrack]);
                set((state) => ({
                  participants: state.participants.map(p => 
                    p.userId === targetUserId 
                      ? { ...p, isVideoEnabled: true, videoStream: videoStream }
                      : p
                  )
                }));
                const roomId = get().currentRoomId;
                if (roomId) {
                  get().updateVoiceChannelParticipant(roomId, targetUserId, {
                    isVideoEnabled: true,
                    videoStream,
                  });
                }
                console.log('📹 callStore: Participant video enabled for:', targetUserId);
              } else {
                // Video disabled - clear stream
                set((state) => ({
                  participants: state.participants.map(p => 
                    p.userId === targetUserId 
                      ? { ...p, isVideoEnabled: false, videoStream: null }
                      : p
                  )
                }));
                const roomId = get().currentRoomId;
                if (roomId) {
                  get().updateVoiceChannelParticipant(roomId, targetUserId, {
                    isVideoEnabled: false,
                    videoStream: null,
                  });
                }
                console.log('📹 callStore: Participant video disabled for:', targetUserId);
              }
            } else if (mediaType === 'screen') {
              // Handle screen share mute/unmute
              if (!isVideoEnabled) {
                // Screen share stopped - remove from remoteScreenShares
                console.log('🖥️ callStore: Screen share stopped for user:', targetUserId);
                get().cleanupScreenShareAudio(targetUserId);
                set((state) => {
                  const newRemoteScreenShares = new Map(state.remoteScreenShares);
                  // Remove all screen shares from this user
                  for (const [key, value] of newRemoteScreenShares.entries()) {
                    if (value.userId === targetUserId) {
                      newRemoteScreenShares.delete(key);
                    }
                  }
                  return { remoteScreenShares: newRemoteScreenShares };
                });
              }
            }
          });

          voiceCallApi.on('newProducer', async (producerData) => {
            const state = get();
            // For LiveKit, newProducer is handled by trackSubscribed
            // Only use handleNewProducer for legacy mediasoup compatibility
            if (state.device && state.recvTransport) {
              await state.handleNewProducer(producerData);
            }
          });

          voiceCallApi.on('producerClosed', (data) => {
            console.log('🎥 Producer closed event received:', data);
            
            const producerId = data.producerId || data;
            const producerSocketId = data.producerSocketId;
            const producerKind = data.kind; // video или audio
            const mediaType = data.mediaType; // screen или camera
            
            console.log('🎥 Producer closed parsed:', { producerId, producerSocketId, producerKind, mediaType });
            
            // Дополнительная диагностика для понимания типа producer
            console.log('🎥 Producer type analysis:', {
              isVideoProducer: producerKind === 'video' && mediaType === 'camera',
              isAudioProducer: producerKind === 'audio',
              isScreenShare: mediaType === 'screen',
              shouldCleanAudio: producerKind === 'audio' || mediaType === 'screen'
            });
            
            // Защита от дублирования обработки
            const state = get();
            if (state.processedProducers && state.processedProducers.has(producerId)) {
              console.log('🎥 Producer already processed, ignoring:', producerId);
              return;
            }
            
            // Отмечаем producer как обработанный
            set(state => ({
              processedProducers: new Set([...(state.processedProducers || []), producerId])
            }));
            
            // Проверяем, является ли это демонстрацией экрана
            if (mediaType === 'screen') {
              const newRemoteScreenShares = new Map(state.remoteScreenShares);
              let removedCount = 0;
              const removedUserIds = new Set();

              for (const [screenShareId, screenShare] of newRemoteScreenShares.entries()) {
                const matchesProducer = screenShareId === producerId;
                const matchesSocket = producerSocketId &&
                  (screenShare.socketId === producerSocketId || screenShare.userId === producerSocketId);

                if (matchesProducer || matchesSocket) {
                  if (screenShare.userId) {
                    removedUserIds.add(screenShare.userId);
                  }
                  newRemoteScreenShares.delete(screenShareId);
                  removedCount += 1;
                }
              }

              if (producerKind === 'audio') {
                const audioOwnerId =
                  state.peerIdToUserIdMap.get(producerSocketId) || producerSocketId;
                if (audioOwnerId) {
                  get().cleanupScreenShareAudio(audioOwnerId);
                }
              } else if (removedUserIds.size > 0) {
                removedUserIds.forEach((ownerId) => get().cleanupScreenShareAudio(ownerId));
              }

              if (removedCount > 0) {
                console.log('Screen share producer closed, removed shares:', removedCount);
                set({ remoteScreenShares: newRemoteScreenShares });
              }
            }
            
            // Проверяем, является ли это вебкамерой (video producer с mediaType camera)
            const userId = state.peerIdToUserIdMap.get(producerSocketId) || producerSocketId;
            
            // Если это аудио producer, не обрабатываем его здесь
            if (producerKind === 'audio' && mediaType !== 'screen') {
              console.log('🎥 Audio producer closed, ignoring to preserve audio stream');
              return;
            }
            
            // Если параметры kind и mediaType не приходят, проверяем по участникам
            let isVideoProducer = false;
            if (producerKind === 'video' && mediaType === 'camera') {
              isVideoProducer = true;
            } else if (mediaType === 'camera') {
              // Если mediaType === 'camera', то это точно video producer
              console.log('🎥 Detected video producer by mediaType:', userId);
              isVideoProducer = true;
            } else if (!producerKind && !mediaType) {
              // Альтернативная проверка: если у участника есть isVideoEnabled, то это может быть video producer
              const participant = state.participants.find(p => p.userId === userId);
              if (participant && participant.isVideoEnabled) {
                console.log('🎥 Detected video producer by participant state:', userId);
                isVideoProducer = true;
              }
            }
            
            if (userId && userId !== state.currentUserId && isVideoProducer) {
              console.log('🎥 Camera video producer closed for user:', userId);
              
              // Обновляем отдельное состояние веб-камеры
              set((state) => {
                const newVideoStates = new Map(state.participantVideoStates);
                newVideoStates.set(userId, false);
                return { participantVideoStates: newVideoStates };
              });
              
              // Обновляем участника - отключаем вебкамеру (для совместимости)
              set((state) => {
                const updatedParticipants = state.participants.map(p => 
                  p.userId === userId 
                    ? { ...p, isVideoEnabled: false, videoStream: null }
                    : p
                );
                console.log('🎥 Updated participants after video close:', updatedParticipants);
                return { participants: updatedParticipants };
              });
            }
            
            // Удаляем consumer только для video producer, не для audio
            if (isVideoProducer || mediaType === 'screen') {
              const consumer = get().consumers.get(producerId);
              if (consumer) {
                console.log('🎥 Closing consumer for video producer:', producerId, 'kind:', consumer.kind);
                consumer.close();
                set((state) => {
                  const newConsumers = new Map(state.consumers);
                  newConsumers.delete(producerId);
                  return { consumers: newConsumers };
                });
              } else {
                console.log('🎥 No consumer found for video producer:', producerId);
              }
            } else {
              console.log('🎥 Preserving consumer for audio producer:', producerId);
              const consumer = get().consumers.get(producerId);
              if (consumer) {
                console.log('🎥 Audio consumer preserved:', producerId, 'kind:', consumer.kind, 'paused:', consumer.paused);
              } else {
                console.log('🎥 No audio consumer found for producer:', producerId);
              }
            }
            
            // ВАЖНО: НЕ очищаем audio elements и gain nodes для video producer!
            // Audio elements должны оставаться активными для аудио потока
            // Очищаем их только если это действительно audio producer (НЕ screen share!)
            if (producerSocketId && producerKind === 'audio' && mediaType !== 'screen') {
              const userId = get().peerIdToUserIdMap.get(producerSocketId);
              if (userId) {
                console.log('🎥 Cleaning up audio elements for audio producer:', producerId);
                // Очищаем audio element и gain node только для audio producer
                const audioElement = get().audioElements.get(userId);
                if (audioElement) {
                  audioElement.pause();
                  audioElement.srcObject = null;
                  if (audioElement.parentNode) {
                    audioElement.parentNode.removeChild(audioElement);
                  }
                }
                
                const gainNode = get().gainNodes.get(userId);
                if (gainNode) {
                  try {
                    gainNode.disconnect();
                  } catch (e) {
                    console.warn('Error disconnecting gain node:', e);
                  }
                }
                
                set((state) => {
                  const newUserVolumes = new Map(state.userVolumes);
                  const newUserMutedStates = new Map(state.userMutedStates);
                  const newShowVolumeSliders = new Map(state.showVolumeSliders);
                  const newGainNodes = new Map(state.gainNodes);
                  const newAudioElements = new Map(state.audioElements);
                  const newPreviousVolumes = new Map(state.previousVolumes);
                  
                  newUserVolumes.delete(userId);
                  newUserMutedStates.delete(userId);
                  newShowVolumeSliders.delete(userId);
                  newGainNodes.delete(userId);
                  newAudioElements.delete(userId);
                  newPreviousVolumes.delete(userId);
                  
                  return {
                    userVolumes: newUserVolumes,
                    userMutedStates: newUserMutedStates,
                    showVolumeSliders: newShowVolumeSliders,
                    gainNodes: newGainNodes,
                    audioElements: newAudioElements,
                    previousVolumes: newPreviousVolumes
                  };
                });
              }
            } else if (producerSocketId && (isVideoProducer || mediaType === 'screen')) {
              console.log('🎥 Video/Screen producer closed - preserving audio elements for user:', get().peerIdToUserIdMap.get(producerSocketId));
            }
          });

          // Обработчик для синхронизации статуса глобального звука
          voiceCallApi.on('globalAudioStateChanged', (data) => {
            const { userId, isGlobalAudioMuted } = data;
            console.log('Global audio state changed for user:', userId, 'muted:', isGlobalAudioMuted);
            
            // Обновляем только отдельное состояние глобального звука
            set((state) => {
              const newGlobalAudioStates = new Map(state.participantGlobalAudioStates);
              newGlobalAudioStates.set(userId, isGlobalAudioMuted);
              return { participantGlobalAudioStates: newGlobalAudioStates };
            });
            
            // Обновляем участников только если нужно (для совместимости)
            set((state) => {
              const updatedParticipants = state.participants.map(p => 
                p.userId === userId ? { ...p, isGlobalAudioMuted } : p
              );
              console.log('Updated participants:', updatedParticipants);
              return { participants: updatedParticipants };
            });
            
            // Обновляем voiceChannelParticipants
            const currentRoomId = get().currentRoomId;
            if (currentRoomId) {
              get().updateVoiceChannelParticipant(currentRoomId, userId, {
                isGlobalAudioMuted,
                isAudioDisabled: isGlobalAudioMuted,
                isDeafened: isGlobalAudioMuted
              });
            }
          });

          const applyRemoteGlobalAudioState = (userId, isGlobalAudioMuted) => {
            if (!userId) return;
            const normalizedUserId = String(userId);
            const deafened = Boolean(isGlobalAudioMuted);

            set((state) => {
              const newGlobalAudioStates = new Map(state.participantGlobalAudioStates);
              newGlobalAudioStates.set(normalizedUserId, deafened);
              return {
                participantGlobalAudioStates: newGlobalAudioStates,
                participants: state.participants.map((participant) =>
                  String(participant.userId) === normalizedUserId
                    ? { ...participant, isGlobalAudioMuted: deafened, isAudioEnabled: !deafened }
                    : participant
                ),
              };
            });

            const currentRoomId = get().currentRoomId;
            if (currentRoomId) {
              get().updateVoiceChannelParticipant(currentRoomId, normalizedUserId, {
                isGlobalAudioMuted: deafened,
                isAudioDisabled: deafened,
                isDeafened: deafened,
              });
            }
          };

          const applyRemoteGlobalMuteState = (userId, isMuted) => {
            if (!userId) return;
            const normalizedUserId = String(userId);
            const mutedState = Boolean(isMuted);

            if (mutedState) {
              get().resetSpeakingState(normalizedUserId);
            }

            set((state) => {
              const newMuteStates = new Map(state.participantMuteStates);
              newMuteStates.set(normalizedUserId, mutedState);
              return {
                participantMuteStates: newMuteStates,
                participants: state.participants.map((participant) =>
                  String(participant.userId) === normalizedUserId
                    ? {
                        ...participant,
                        isMuted: mutedState,
                        isSpeaking: mutedState ? false : participant.isSpeaking,
                      }
                    : participant
                ),
              };
            });

            const currentRoomId = get().currentRoomId;
            if (currentRoomId) {
              get().updateVoiceChannelParticipant(currentRoomId, normalizedUserId, {
                isMuted: mutedState,
                ...(mutedState ? { isSpeaking: false } : {}),
              });
            }
          };

          if (voiceCallApi.socket) {
            voiceCallApi.socket.on('globalAudioState', (data) => {
              applyRemoteGlobalAudioState(data?.userId, data?.isGlobalAudioMuted);
            });
            voiceCallApi.socket.on('globalMuteState', (data) => {
              applyRemoteGlobalMuteState(data?.userId, data?.isMuted);
            });
          }
          
          set({ isConnected: true, connecting: false, processedProducers: new Set() });
          
          // Отправляем начальные состояния на сервер
          if (voiceCallApi.socket) {
            voiceCallApi.socket.emit('muteState', { isMuted: get().isMuted });
            voiceCallApi.socket.emit('audioState', { isEnabled: !get().isGlobalAudioMuted });
          }
        } catch (error) {
          console.error('Failed to initialize call:', error);
          set({ error: error.message, connecting: false });
        }
      },
      
      applyExistingPeers: async (existingPeers) => {
        if (!Array.isArray(existingPeers)) return;

        const state = get();
        const existingByUserId = new Map(
          (state.participants || []).map((participant) => [
            String(participant.userId),
            participant,
          ]),
        );
        const newMap = new Map();
        const muteStates = new Map(state.participantMuteStates);
        const audioStates = new Map(state.participantAudioStates);
        const globalAudioStates = new Map(state.participantGlobalAudioStates);

        const peerIdFor = (peer) => {
          const peerId = peer.peerId || peer.id;
          // Media-only snapshots identify peers by user ID. Keep the actual
          // signaling socket ID from the last join acknowledgement when available.
          return peerId && peerId !== peer.userId ? peerId :
            existingByUserId.get(String(peer.userId))?.peerId || peer.userId;
        };

        existingPeers.forEach((peer) => {
          const id = String(peer.userId);
          if (peer.isMuted !== undefined) muteStates.set(id, peer.isMuted);
          if (peer.isAudioEnabled !== undefined) audioStates.set(id, peer.isAudioEnabled);
          if (peer.isGlobalAudioMuted !== undefined) globalAudioStates.set(id, peer.isGlobalAudioMuted);
          const socketId = peerIdFor(peer);
          if (socketId && peer.userId) {
            newMap.set(socketId, peer.userId);
          }
        });

        const buildParticipantFromPeer = (peer) => {
          const previous = existingByUserId.get(String(peer.userId));
          return {
            userId: peer.userId,
            peerId: peerIdFor(peer),
            name: peer.name || previous?.name,
            isMuted: peer.isMuted ?? previous?.isMuted ?? false,
            isAudioEnabled: peer.isAudioEnabled !== undefined
              ? peer.isAudioEnabled
              : (previous?.isAudioEnabled ?? true),
            isGlobalAudioMuted: peer.isGlobalAudioMuted ?? previous?.isGlobalAudioMuted ?? false,
            isServerMuted: Boolean(peer.isServerMuted ?? previous?.isServerMuted),
            isServerDeafened: Boolean(peer.isServerDeafened ?? previous?.isServerDeafened),
            isSpeaking: previous?.isSpeaking ?? false,
            avatar: previous?.avatar ?? null,
            avatarColor: previous?.avatarColor ?? '#5865f2',
            banner: previous?.banner ?? null,
            nameplate: previous?.nameplate ?? null,
            avatarDecoration: previous?.avatarDecoration ?? null,
            videoStream: previous?.videoStream,
            isVideoEnabled: previous?.isVideoEnabled ?? false,
          };
        };

        set({
          peerIdToUserIdMap: newMap,
          participantMuteStates: muteStates,
          participantAudioStates: audioStates,
          participantGlobalAudioStates: globalAudioStates,
          participants: existingPeers.map(buildParticipantFromPeer),
        });

        const applyRoomId = normalizeChannelId(get().currentRoomId);

        await Promise.all(existingPeers.map(async (peer) => {
          const previous = existingByUserId.get(String(peer.userId));
          if (participantHasProfileMedia(previous)) {
            return;
          }

          try {
            const profile = await userApi.getProfile(peer.userId);
            if (!profile) return;

            if (normalizeChannelId(get().currentRoomId) !== applyRoomId) {
              return;
            }

            const presentation = buildProfilePresentation(profile);
            if (!presentation) return;

            set((currentState) => ({
              participants: currentState.participants.map((participant) =>
                String(participant.userId) === String(peer.userId)
                  ? { ...participant, ...presentation }
                  : participant
              ),
            }));
          } catch (error) {
            console.warn('Failed to load profile for existing peer:', peer.userId, error);
          }
        }));

        get().assignDefaultSpatialPositions();

        const roomId = normalizeChannelId(get().currentRoomId);
        if (roomId && roomId === applyRoomId) {
          await get().refreshVoiceChannelParticipantsList(roomId);
        }
      },

      refreshVoiceChannelParticipantsList: async (roomId) => {
        const afterJoinState = get();
        const currentUserData = {
          odUserId: afterJoinState.currentUserId,
          userId: afterJoinState.currentUserId,
          userName: afterJoinState.currentUserName,
          isMuted: afterJoinState.isMuted,
          isGlobalAudioMuted: afterJoinState.isGlobalAudioMuted || false,
          isAudioDisabled: afterJoinState.isGlobalAudioMuted || false,
          isDeafened: afterJoinState.isGlobalAudioMuted || false,
          avatar: null,
          avatarColor: '#5865f2',
          banner: null,
          nameplate: null,
          avatarDecoration: null,
        };

        const selfParticipant = afterJoinState.participants.find(
          (participant) => String(participant.userId) === String(afterJoinState.currentUserId),
        );

        const cached = afterJoinState.selfVoiceProfile;
        if (cached?.userId === String(afterJoinState.currentUserId)) {
          Object.assign(currentUserData, cached.profile);
        } else if (participantHasProfileMedia(selfParticipant)) {
          currentUserData.avatar = selfParticipant.avatar ?? null;
          currentUserData.avatarColor = selfParticipant.avatarColor || '#5865f2';
          currentUserData.banner = selfParticipant.banner ?? null;
          currentUserData.nameplate = selfParticipant.nameplate ?? null;
          currentUserData.avatarDecoration = selfParticipant.avatarDecoration ?? null;
        } else {
          try {
            const profile = await userApi.getProfile(afterJoinState.currentUserId);
            const presentation = buildProfilePresentation(profile);
            if (presentation) {
              get().rememberSelfVoiceProfile(afterJoinState.currentUserId, presentation);
              currentUserData.avatar = presentation.avatar;
              currentUserData.avatarColor = presentation.avatarColor;
              currentUserData.banner = presentation.banner;
              currentUserData.nameplate = presentation.nameplate;
              currentUserData.avatarDecoration = presentation.avatarDecoration;
            }
          } catch (error) {
            console.warn('Failed to load current user profile for voice channel:', error);
          }
        }

        const channelParticipants = [
          currentUserData,
          ...afterJoinState.participants.map((participant) => ({
            odUserId: participant.userId,
            userId: participant.userId,
            userName: participant.name || participant.userName,
            isMuted: participant.isMuted,
            isGlobalAudioMuted: participant.isGlobalAudioMuted || false,
            isAudioDisabled: participant.isGlobalAudioMuted || false,
            isDeafened: participant.isGlobalAudioMuted || false,
            avatar: participant.avatar,
            avatarColor: participant.avatarColor || '#5865f2',
            banner: participant.banner ?? null,
            nameplate: participant.nameplate || null,
            avatarDecoration: participant.avatarDecoration || null,
          })),
        ];

        get().setVoiceChannelParticipants(normalizeChannelId(roomId), channelParticipants);
      },

      resyncActiveCall: async (roomId, generation = voiceJoinGeneration) => {
        const state = get();
        const current = () => isVoiceJoinCurrent(generation) &&
          isSameVoiceChannel(desiredVoiceRoom, roomId) && isSameVoiceChannel(get().currentRoomId, roomId);
        if (!current() || !voiceCallApi.socket?.connected) return;
        const profile = state.selfVoiceProfile?.userId === String(state.currentUserId)
          ? state.selfVoiceProfile.profile : null;
        const response = await voiceCallApi.joinRoom(
          roomId, state.currentUserName, state.currentUserId, state.isMuted,
          !state.isGlobalAudioMuted, profile?.avatar, profile?.avatarColor,
          profile?.nameplate, state.currentCallServerId, true
        );
        if (!current()) return;
        const room = voiceCallApi.room;
        if (room?.state !== ConnectionState.Connected) return; // RoomEvent.Reconnected retries.

        const peers = new Map(voiceCallApi.getExistingRemotePeers().map(peer => [String(peer.userId), peer]));
        for (const peer of response.existingPeers || []) peers.set(String(peer.userId), peer);
        const profilesReady = get().applyExistingPeers([...peers.values()]);
        voiceCallApi.syncExistingRemoteTracks();
        voiceChannelService.subscribeToChannel(roomId);
        voiceChannelService.requestChannelParticipants(roomId, true);

        // A full ICE/session restart can replace the microphone publication even
        // though the capture graph and incoming audio are still running.
        const mixTrack = getMixedPublishTrack();
        if (!state.localVoiceActivityDetector || state.localStream?.getAudioTracks()[0]?.readyState !== 'live' ||
            (usesInAppSoundpad() && mixTrack?.readyState !== 'live')) {
          await get().createAudioStream();
        } else if (usesInAppSoundpad()) {
          const mic = room.localParticipant.getTrackPublication(Track.Source.Microphone);
          applyVoiceActivationTransmissionFromDetector(get());
          if (!mic?.track) {
            await room.localParticipant.publishTrack(mixTrack, { source: Track.Source.Microphone });
          } else if (mic.track.mediaStreamTrack !== mixTrack) {
            await mic.track.replaceTrack(mixTrack);
          }
          if (!current() || room !== voiceCallApi.room) return;
          if (!room.localParticipant.isMicrophoneEnabled) await room.localParticipant.setMicrophoneEnabled(true);
          for (const context of [state.audioContext, soundpadInAppMixer.getAudioContext()]) {
            if (context?.state === 'suspended') context.resume().catch(console.warn);
          }
          applyVoiceActivationTransmissionFromDetector(get());
        }
        await profilesReady;
        if (!current() || !voiceCallApi.socket?.connected) return;
        voiceCallApi.broadcastMuteState(get().isMuted);
        voiceCallApi.socket.emit('audioState', {
          isEnabled: !get().isGlobalAudioMuted, isGlobalAudioMuted: get().isGlobalAudioMuted,
          userId: get().currentUserId,
        });
      },

      // Присоединение к комнате (очередь + generation — защита от гонок при быстром переключении каналов)
      joinRoom: async (roomId, channelName = null, serverId = null) => {
        const joinGen = bumpVoiceJoinGeneration();
        const normalizedRoomId = normalizeChannelId(roomId);
        desiredVoiceRoom = normalizedRoomId;

        return enqueueVoiceJoin(async () => {
          if (!isVoiceJoinCurrent(joinGen)) return;
          const state = get();

          if (
            state.isInCall &&
            isSameVoiceChannel(state.currentRoomId, normalizedRoomId) &&
            voiceCallApi.room
          ) {
            const finalChannelName = channelName || state.currentCall?.channelName || normalizedRoomId;
            const normalizedServerId = serverId ? String(serverId) : state.currentCallServerId;
            if (
              state.currentCall?.channelName !== finalChannelName ||
              (serverId && String(state.currentCallServerId) !== String(serverId))
            ) {
              set({
                currentCallServerId: normalizedServerId,
                currentCall: {
                  joinedAt: state.currentCall?.joinedAt ?? new Date().toISOString(),
                  channelId: normalizedRoomId,
                  channelName: finalChannelName,
                  serverId: normalizedServerId,
                },
              });
            }
            get().registerCallOnlyVoiceChannel(normalizedRoomId, finalChannelName);
            console.log('joinRoom: Already in this room, resyncing participants');
            try {
              await get().resyncActiveCall(normalizedRoomId);
            } catch (error) {
              console.warn('[callStore] Resync failed, scheduling recovery:', error);
              get().recoverActiveCall();
            }
            return;
          }

          if (!state.isConnected && !voiceCallApi.isConnected) {
            console.error('joinRoom: Not connected to voice server');
            throw new Error('Not connected to voice server');
          }

          if (
            state.isInCall &&
            state.currentRoomId &&
            !isSameVoiceChannel(state.currentRoomId, normalizedRoomId)
          ) {
            await get()._leaveRoomCore();
            if (!isVoiceJoinCurrent(joinGen)) {
              console.log('joinRoom: superseded after leave');
              return;
            }
          }

          try {
            beginVoiceJoinSoundSuppress();
            console.log('Joining room:', normalizedRoomId, 'channelName:', channelName);

            const finalChannelName = channelName || normalizedRoomId;

            set({
              participants: [],
              peerIdToUserIdMap: new Map(),
              participantMuteStates: new Map(),
              participantAudioStates: new Map(),
              participantGlobalAudioStates: new Map(),
              participantVideoStates: new Map(),
              participantSpeakingStates: new Map(),
            });

            let userAvatar = null;
            let userAvatarColor = '#5865f2';
            let userNameplate = null;
            try {
              const profile = await userApi.getProfile(state.currentUserId);
              if (profile) {
                userAvatar = profile.avatar || null;
                userAvatarColor = profile.avatarColor || '#5865f2';
                userNameplate = profile.nameplate || null;
              }
            } catch (err) {
              console.warn('Failed to load profile for joinRoom:', err);
            }

            if (!isVoiceJoinCurrent(joinGen)) {
              console.log('joinRoom: superseded after profile load');
              return;
            }

            const response = await voiceCallApi.joinRoom(
              normalizedRoomId,
              state.currentUserName,
              state.currentUserId,
              state.isMuted,
              !state.isGlobalAudioMuted,
              userAvatar,
              userAvatarColor,
              userNameplate,
              serverId
            );

            if (!isVoiceJoinCurrent(joinGen)) {
              console.log('joinRoom: superseded after LiveKit join');
              return;
            }

            set({
              currentRoomId: normalizedRoomId,
              currentCallServerId: serverId ? String(serverId) : null,
              isInCall: true,
              error: null,
              currentCall: {
                joinedAt: new Date().toISOString(),
                channelId: normalizedRoomId,
                channelName: finalChannelName,
                serverId: serverId ? String(serverId) : null,
              },
            });
            get().registerCallOnlyVoiceChannel(normalizedRoomId, finalChannelName);
            if (voiceCallApi.joinedSocketId !== voiceCallApi.socket?.id) get().recoverActiveCall();

            if (response.existingPeers?.length) {
              await get().applyExistingPeers(response.existingPeers);
              rememberExistingPeersForJoinSound(response.existingPeers);
            } else {
              await get().refreshVoiceChannelParticipantsList(normalizedRoomId);
            }

            if (!isVoiceJoinCurrent(joinGen)) {
              return;
            }

            voiceCallApi.syncExistingRemoteTracks();

            if (response.existingProducers?.length) {
              for (const producer of response.existingProducers) {
                if (!isVoiceJoinCurrent(joinGen)) return;
                try {
                  await get().handleNewProducer(producer);
                } catch (error) {
                  console.error('Failed to process existing producer:', error);
                }
              }
            }

            await get().createAudioStream();

            if (!isVoiceJoinCurrent(joinGen)) {
              return;
            }

            const currentState = get();
            if (voiceCallApi.socket) {
              voiceCallApi.socket.emit('muteState', { isMuted: currentState.isMuted });
              voiceCallApi.socket.emit('audioState', {
                isEnabled: !currentState.isGlobalAudioMuted,
                isGlobalAudioMuted: currentState.isGlobalAudioMuted,
                userId: currentState.currentUserId,
              });
            }

            await get().refreshVoiceChannelParticipantsList(normalizedRoomId);

            voiceChannelService.subscribeToChannel(normalizedRoomId);
            voiceChannelService.requestChannelParticipants(normalizedRoomId, true);

            if (!response.alreadyJoined) {
              audioNotificationManager.playUserJoinedSound({
                dedupeKey: 'self',
              }).catch((error) => {
                console.warn('Failed to play user joined sound for self:', error);
              });
            }
          } catch (error) {
            if (isVoiceJoinCurrent(joinGen) && !isBenignVoiceJoinError(error)) {
              console.error('Failed to join room:', error);
              set({ error: error.message });
            } else if (isBenignVoiceJoinError(error)) {
              console.log('Ignored benign voice join disconnect:', error?.message ?? error);
            }
          } finally {
            endVoiceJoinSoundSuppress();
          }
        });
      },
      
      // Инициализация устройства
      initializeDevice: async (routerRtpCapabilities) => {
        try {
          const device = await voiceCallApi.initializeDevice(routerRtpCapabilities);
          set({ device });
          await get().createTransports();
        } catch (error) {
          console.error('Failed to initialize device:', error);
          set({ error: error.message });
        }
      },
      
      // Создание транспортов
      createTransports: async () => {
        try {
          const state = get();
          if (!state.device) return;
          
          // Создание send transport
          const sendTransportData = await voiceCallApi.createWebRtcTransport();
          const sendTransport = state.device.createSendTransport({
            id: sendTransportData.id,
            iceParameters: sendTransportData.iceParameters,
            iceCandidates: sendTransportData.iceCandidates,
            dtlsParameters: sendTransportData.dtlsParameters,
            iceServers: ICE_SERVERS
          });

          sendTransport.on('connect', async ({ dtlsParameters }, callback, errback) => {
            try {
              await voiceCallApi.connectTransport(sendTransportData.id, dtlsParameters);
              callback();
            } catch (error) {
              errback(error);
            }
          });

          sendTransport.on('produce', async ({ kind, rtpParameters, appData }, callback, errback) => {
            try {
              const { id } = await voiceCallApi.produce(sendTransportData.id, kind, rtpParameters, appData);
              callback({ id });
            } catch (error) {
              errback(error);
            }
          });

          // Создание recv transport
          const recvTransportData = await voiceCallApi.createWebRtcTransport();
          const recvTransport = state.device.createRecvTransport({
            id: recvTransportData.id,
            iceParameters: recvTransportData.iceParameters,
            iceCandidates: recvTransportData.iceCandidates,
            dtlsParameters: recvTransportData.dtlsParameters,
            iceServers: ICE_SERVERS
          });

          recvTransport.on('connect', async ({ dtlsParameters }, callback, errback) => {
            try {
              await voiceCallApi.connectTransport(recvTransportData.id, dtlsParameters);
              callback();
            } catch (error) {
              errback(error);
            }
          });

          set({ sendTransport, recvTransport });
          console.log('Transports created');
        } catch (error) {
          console.error('Failed to create transports:', error);
          set({ error: error.message });
        }
      },
      
      // Обработка нового producer
      handleNewProducer: async (producerData) => {
        try {
          const state = get();
          if (!state.device || !state.recvTransport) return;
          
          const consumerData = await voiceCallApi.consume(
            state.device.rtpCapabilities,
            producerData.producerId,
            state.recvTransport.id
          );

          const consumer = await state.recvTransport.consume({
            id: consumerData.id,
            producerId: producerData.producerId,
            kind: producerData.kind,
            rtpParameters: consumerData.rtpParameters
          });

          set((state) => {
            const newConsumers = new Map(state.consumers);
            newConsumers.set(consumerData.id, consumer);
            return { consumers: newConsumers };
          });
          
          const socketId = producerData.producerSocketId;
          const userId = state.peerIdToUserIdMap.get(socketId) || socketId;
          
          // Проверяем, является ли это демонстрацией экрана
          const isScreenShare = producerData.appData?.mediaType === 'screen';
          console.log('callStore handleNewProducer: isScreenShare=', isScreenShare, 'kind=', producerData.kind, 'userId=', userId, 'currentUserId=', state.currentUserId, 'producerUserId=', producerData.appData?.userId);
          
          // Для демонстрации экрана обрабатываем video и audio отдельно
          if (isScreenShare) {
            // Проверяем, что это не наша собственная демонстрация экрана
            const producerUserId = producerData.appData?.userId;
            if (producerUserId === state.currentUserId) {
              console.log('Skipping own screen share producer in handleNewProducer', { userId, currentUserId: state.currentUserId, producerUserId });
              return;
            }
            
            console.log('Screen share producer detected in callStore:', { kind: producerData.kind, userId });
            
            if (producerData.kind === 'video') {
              // Создаем MediaStream из consumer track для отображения
              const screenStream = new MediaStream([consumer.track]);
              
              const currentState = get();
              const newRemoteScreenShares = new Map(currentState.remoteScreenShares);
              newRemoteScreenShares.set(producerData.producerId, {
                stream: screenStream,
                producerId: producerData.producerId,
                userId: userId,
                userName: producerData.appData?.userName || 'Unknown',
                socketId: socketId
              });
              
              set({ remoteScreenShares: newRemoteScreenShares });
            } else if (producerData.kind === 'audio') {
              console.log('Screen share audio producer detected, creating audio element');

              const normalizedUserId = String(userId);
              const screenShareAudioKey = getScreenShareAudioKey(normalizedUserId);
              const existingElement = get().audioElements.get(screenShareAudioKey);
              if (existingElement) {
                try {
                  existingElement.pause();
                  existingElement.srcObject = null;
                  if (existingElement.parentNode) {
                    existingElement.parentNode.removeChild(existingElement);
                  }
                } catch (e) {
                  console.warn('Error cleaning previous screen share audio element:', e);
                }
              }

              const audioElement = document.createElement('audio');
              audioElement.srcObject = new MediaStream([consumer.track]);
              audioElement.autoplay = true;
              audioElement.playsInline = true;
              audioElement.controls = false;
              audioElement.style.display = 'none';

              document.body.appendChild(audioElement);

              const currentState = get();
              const newAudioElements = new Map(currentState.audioElements);
              newAudioElements.set(screenShareAudioKey, audioElement);
              const newScreenShareAudioUserIds = new Set(currentState.screenShareAudioUserIds);
              newScreenShareAudioUserIds.add(normalizedUserId);

              set({
                audioElements: newAudioElements,
                screenShareAudioUserIds: newScreenShareAudioUserIds,
              });

              get().applyScreenShareAudioPlayback(normalizedUserId);

              console.log('Screen share audio element created:', screenShareAudioKey);
            }
            
            return;
          }

          // Обработка video producers (вебкамера)
          if (producerData.kind === 'video' && producerData.appData?.mediaType === 'camera') {
            console.log('🎥 Camera video producer detected, updating participant video stream');
            console.log('🎥 Producer data:', { userId, producerUserId: producerData.appData?.userId, currentUserId: state.currentUserId });
            
            // Проверяем, есть ли уже videoStream у участника
            const existingParticipant = state.participants.find(p => p.userId === userId);
            if (existingParticipant && existingParticipant.videoStream) {
              console.log('🎥 Participant already has video stream, skipping creation');
              return;
            }
            
            // Создаем MediaStream из consumer track
            const videoStream = new MediaStream([consumer.track]);
            console.log('🎥 Created video stream:', videoStream);
            
            // Обновляем участника с video stream
            set((state) => {
              const updatedParticipants = state.participants.map(p => 
                p.userId === userId 
                  ? { ...p, isVideoEnabled: true, videoStream: videoStream }
                  : p
              );
              console.log('🎥 Updated participants:', updatedParticipants);
              return { participants: updatedParticipants };
            });
            
            return;
          }
          
          const mediaStream = new MediaStream([consumer.track]);
          await get().setupParticipantVoiceAudio(userId, mediaStream);
          console.log('Audio playback started for peer:', userId);

          await voiceCallApi.resumeConsumer(consumerData.id);
          console.log('New consumer created:', consumerData.id);
        } catch (error) {
          console.error('Failed to handle new producer:', error);
        }
      },
      
      // Создание аудио потока
      // Для LiveKit аудио публикуется автоматически при подключении к комнате
      // Этот метод теперь только инициализирует локальный поток и шумоподавление
      createAudioStream: async () => {
        try {
          const state = get();
          
          const room = voiceCallApi.getRoom();
          if (!room) {
            console.warn('No LiveKit room available, skipping audio stream creation');
            return;
          }
          
          if (state.localStream) {
            state.localStream.getTracks().forEach((track) => {
              if (track.readyState !== 'ended') {
                track.stop();
              }
            });
          }
          
          if (state.noiseSuppressionManager) {
            state.noiseSuppressionManager.cleanup();
          }

          const getLiveKitMicStream = () => {
            const liveKitTrack = voiceCallApi.getLocalAudioTrack();
            if (
              liveKitTrack?.mediaStreamTrack &&
              liveKitTrack.mediaStreamTrack.readyState !== 'ended'
            ) {
              return new MediaStream([liveKitTrack.mediaStreamTrack]);
            }
            return null;
          };

          let stream = getLiveKitMicStream();
          if (!stream && !usesInAppSoundpad()) {
            await room.localParticipant.setMicrophoneEnabled(!state.isMuted);
            await new Promise((resolve) => setTimeout(resolve, 200));
            stream = getLiveKitMicStream();
          }

          const savedNoiseSuppression = localStorage.getItem('noiseSuppression');
          const wantsNoiseSuppression = savedNoiseSuppression
            ? JSON.parse(savedNoiseSuppression)
            : false;

          const buildMicConstraints = () => getAudioInputMediaConstraints().audio;

          if (!stream || wantsNoiseSuppression || usesInAppSoundpad()) {
            const capturedStream = await navigator.mediaDevices.getUserMedia({
              audio: buildMicConstraints(),
            });
            stream = capturedStream;
          }

          set({ localStream: stream, audioStream: stream });
          
          // Инициализация audio context
          let audioContext = state.audioContext;
          if (!audioContext || audioContext.state === 'closed') {
            audioContext = new (window.AudioContext || window.webkitAudioContext)({
              sampleRate: 48000,
              latencyHint: 'interactive'
            });
            set({ audioContext });
          }
          
          if (audioContext.state === 'suspended') {
            await audioContext.resume();
          }
          
          const vadSourceStream = stream;
          let streamForPublish = stream;

          const noiseSuppressionManager = new NoiseSuppressionManager();
          await noiseSuppressionManager.initialize(stream, audioContext);
          noiseSuppressionManager.setNoiseGateThreshold(
            micThresholdToNoiseGateOpenDb(volumeStorage.getMicThreshold()),
          );
          set({ noiseSuppressionManager });

          if (wantsNoiseSuppression) {
            await noiseSuppressionManager.enable(state.noiseSuppressionMode || 'rnnoise');
            set({ isNoiseSuppressed: true });
            streamForPublish = noiseSuppressionManager.getProcessedStream() || stream;
          }

          if (usesInAppSoundpad()) {
            await soundpadInAppMixer.attachMicStream(streamForPublish);
            soundpadInAppMixer.setVoiceActivationOpen(false);
            streamForPublish = soundpadInAppMixer.getMixedStream();
            set({ audioStream: streamForPublish });
          }

          try {
            // Clone mic track for VAD so voice-activation gating / LiveKit mute
            // cannot silence the detector (indicator froze after unmute).
            const sourceTrack = vadSourceStream.getAudioTracks?.()[0];
            const vadStream = sourceTrack
              ? new MediaStream([sourceTrack.clone()])
              : vadSourceStream;
            const previousVadStream = get().localVadMediaStream;
            if (previousVadStream && previousVadStream !== vadSourceStream) {
              previousVadStream.getTracks().forEach((track) => {
                try {
                  track.stop();
                } catch (_) {
                  /* ignore */
                }
              });
            }
            set({ localVadMediaStream: vadStream });
            await get().initializeLocalVAD(vadStream, audioContext);
          } catch (vadError) {
            console.warn('[VAD] Failed to initialize local VAD:', vadError);
          }

          try {
            get().initializeSpeakingStateListener();
          } catch (listenerError) {
            console.warn('[VAD] Failed to initialize speaking state listener:', listenerError);
          }

          const audioTrack = streamForPublish.getAudioTracks()[0];

          if (!audioTrack) {
            throw new Error('No audio track in stream');
          }

          const publishMicEnabled = usesInAppSoundpad() ? true : !state.isMuted;

          const publishTrack = streamForPublish.getAudioTracks()[0];
          const needsCustomPublish = wantsNoiseSuppression || usesInAppSoundpad();

          if (needsCustomPublish && publishTrack) {
            try {
              await unpublishLegacySoundpadTracks(room.localParticipant);
              await room.localParticipant.setMicrophoneEnabled(false);
              const microphonePublication = room.localParticipant.getTrackPublication('microphone');

              if (microphonePublication?.track) {
                await microphonePublication.track.replaceTrack(publishTrack);
              } else {
                await room.localParticipant.publishTrack(publishTrack, {
                  source: Track.Source.Microphone,
                  name: 'microphone',
                });
              }

              await room.localParticipant.setMicrophoneEnabled(publishMicEnabled);
            } catch (error) {
              console.warn('Failed to publish custom audio track via LiveKit:', error);
              await room.localParticipant.setMicrophoneEnabled(publishMicEnabled);
            }
          } else {
            try {
              await room.localParticipant.setMicrophoneEnabled(publishMicEnabled);
              console.log('Audio track published via LiveKit');
            } catch (error) {
              console.warn('Failed to publish audio track via LiveKit:', error);
            }
          }
          
          applyVoiceActivationTransmissionFromDetector(get());

          await applyLiveVoiceCallSettings(get());

          console.log('Audio stream created with noise suppression support');
        } catch (error) {
          console.error('Failed to create audio stream:', error);
          set({ error: error.message });
        }
      },
      
      applyServerVoiceModeration: async (data) => {
        const serverId = data?.serverId ? String(data.serverId) : null;
        if (!serverId) {
          console.warn('applyServerVoiceModeration: missing serverId');
          return;
        }

        let state = get();
        const targetUserId =
          data?.userId != null
            ? String(data.userId)
            : String(state.currentUserId || '');
        if (!targetUserId) return;

        const isSelf = targetUserId === String(state.currentUserId);
        const serverMuted = Boolean(data?.serverMuted);
        const serverDeafened = Boolean(data?.serverDeafened);
        const channelId =
          data?.channelId != null
            ? normalizeChannelId(data.channelId)
            : normalizeChannelId(state.currentRoomId);

        const participantUpdates = {
          isServerMuted: serverMuted,
          isServerDeafened: serverDeafened,
        };
        if (data?.isMuted !== undefined) {
          participantUpdates.isMuted = Boolean(data.isMuted);
        }
        if (data?.isGlobalAudioMuted !== undefined) {
          const deafened = Boolean(data.isGlobalAudioMuted);
          participantUpdates.isGlobalAudioMuted = deafened;
          participantUpdates.isAudioDisabled = deafened;
          participantUpdates.isDeafened = deafened;
        }

        if (isSelf) {
          set((prev) => {
            const serverVoiceModerationByServer = new Map(prev.serverVoiceModerationByServer);
            serverVoiceModerationByServer.set(serverId, {
              isServerMuted: serverMuted,
              isServerDeafened: serverDeafened,
            });
            return { serverVoiceModerationByServer };
          });
        }

        const isActiveServerCall =
          state.isInCall &&
          state.currentCallServerId &&
          String(state.currentCallServerId) === serverId;

        if (isSelf && isActiveServerCall && data?.isMuted !== undefined) {
          const muted = Boolean(data.isMuted);
          localStorage.setItem('micMuted', JSON.stringify(muted));

          if (serverMuted || muted) {
            try {
              if (usesInAppSoundpad()) {
                await voiceCallApi.setMicrophoneEnabled(true);
                voiceCallApi.broadcastMuteState(muted);
              } else {
                await voiceCallApi.setMicrophoneEnabled(!muted);
                voiceCallApi.broadcastMuteState(muted);
              }
              applyVoiceActivationTransmission(get(), false);
            } catch (error) {
              console.warn('Failed to apply server mic moderation:', error);
              voiceCallApi.broadcastMuteState(muted);
            }
          } else {
            set({ isMuted: muted });
            applyVoiceActivationTransmissionFromDetector(get());
          }

          if (muted) {
            get().resetSpeakingState(targetUserId);
          }
        }

        if (
          isSelf &&
          isActiveServerCall &&
          serverDeafened &&
          data?.isGlobalAudioMuted !== undefined
        ) {
          const deafened = Boolean(data.isGlobalAudioMuted);
          localStorage.setItem('audioMuted', JSON.stringify(deafened));
          set({
            isGlobalAudioMuted: deafened,
            isAudioEnabled: !deafened,
          });
          get().applyAllParticipantAudioRouting();
          get().applyAllScreenShareAudioPlayback();
        }

        set((prev) => {
          const newMuteStates = new Map(prev.participantMuteStates);
          const newGlobalAudioStates = new Map(prev.participantGlobalAudioStates);

          if (participantUpdates.isMuted !== undefined) {
            newMuteStates.set(targetUserId, participantUpdates.isMuted);
          }
          if (participantUpdates.isGlobalAudioMuted !== undefined) {
            newGlobalAudioStates.set(targetUserId, participantUpdates.isGlobalAudioMuted);
          }

          const nextState = {
            participantMuteStates: newMuteStates,
            participantGlobalAudioStates: newGlobalAudioStates,
            participants: prev.participants.map((p) =>
              String(p.userId) === targetUserId
                ? {
                    ...p,
                    ...participantUpdates,
                    isSpeaking: participantUpdates.isMuted ? false : p.isSpeaking,
                    ...(participantUpdates.isGlobalAudioMuted !== undefined
                      ? { isAudioEnabled: !participantUpdates.isGlobalAudioMuted }
                      : {}),
                  }
                : p
            ),
          };

          if (isSelf && isActiveServerCall) {
            if (participantUpdates.isMuted !== undefined) {
              nextState.isMuted = participantUpdates.isMuted;
            }
            if (participantUpdates.isGlobalAudioMuted !== undefined) {
              nextState.isGlobalAudioMuted = participantUpdates.isGlobalAudioMuted;
              nextState.isAudioEnabled = !participantUpdates.isGlobalAudioMuted;
            }
          }

          return nextState;
        });

        if (channelId) {
          get().updateVoiceChannelParticipant(channelId, targetUserId, participantUpdates);
        }
      },

      /**
       * Apply mic mute without Discord coupling. Used by toggleMute / toggleGlobalAudio.
       * @param {boolean} newMutedState
       * @param {{ playSound?: boolean }} [options]
       */
      applyMicrophoneMute: async (newMutedState, options = {}) => {
        const { playSound = true } = options;
        const state = get();

        const { isServerMuted } = selectActiveServerVoiceModeration(state);
        if (!newMutedState && isServerMuted) {
          return false;
        }
        if (state.isMuted === newMutedState) {
          return true;
        }

        localStorage.setItem('micMuted', JSON.stringify(newMutedState));

        const userId = state.currentUserId;
        const normalizedUserId = userId != null ? String(userId) : null;

        set({ isMuted: newMutedState });

        if (normalizedUserId) {
          set((currentState) => {
            const newMuteStates = new Map(currentState.participantMuteStates);
            newMuteStates.set(normalizedUserId, newMutedState);
            return {
              participantMuteStates: newMuteStates,
              participants: currentState.participants.map((p) =>
                String(p.userId) === normalizedUserId
                  ? { ...p, isMuted: newMutedState, isSpeaking: newMutedState ? false : p.isSpeaking }
                  : p
              ),
            };
          });

          const currentRoomId = get().currentRoomId;
          if (currentRoomId) {
            get().updateVoiceChannelParticipant(currentRoomId, normalizedUserId, {
              isMuted: newMutedState,
            });
          }

          if (newMutedState) {
            get().resetSpeakingState(normalizedUserId);
            const vadDetector = get().localVoiceActivityDetector;
            if (vadDetector?.forceReset) {
              vadDetector.forceReset();
            }
          }
        }

        voiceCallApi.broadcastMuteState(newMutedState);

        if (playSound) {
          if (newMutedState) {
            audioNotificationManager.playMicMutedSound().catch(() => {});
          } else {
            audioNotificationManager.playMicUnmutedSound().catch(() => {});
          }
        }

        try {
          if (usesInAppSoundpad()) {
            if (newMutedState) {
              applyVoiceActivationTransmission(get(), false);
            } else {
              await voiceCallApi.setMicrophoneEnabled(true);
              const mixedTrack = soundpadInAppMixer.getMixedStream()?.getAudioTracks()[0];
              if (mixedTrack) {
                mixedTrack.enabled = true;
              }
              // Resume AudioContext + re-evaluate VAD after unmute (WebView2 often suspends).
              await get().resumeCallAudioIfSuspended?.();
              applyVoiceActivationTransmissionFromDetector(get());
              const speaking =
                get().localVoiceActivityDetector?.getSpeakingState?.() ?? false;
              if (speaking && normalizedUserId) {
                get().updateSpeakingState(normalizedUserId, true);
              }
            }
          } else {
            await voiceCallApi.setMicrophoneEnabled(!newMutedState);
            if (newMutedState) {
              applyVoiceActivationTransmission(get(), false);
            } else {
              await get().resumeCallAudioIfSuspended?.();
              applyVoiceActivationTransmissionFromDetector(get());
              const speaking =
                get().localVoiceActivityDetector?.getSpeakingState?.() ?? false;
              if (speaking && normalizedUserId) {
                get().updateSpeakingState(normalizedUserId, true);
              }
            }
          }
        } catch (error) {
          console.warn('Failed to toggle microphone via LiveKit:', error);
        }

        notifyVoiceCallOverlaySync();
        return true;
      },

      /**
       * Apply headphones / deafen without Discord mic coupling.
       * @param {boolean} newMutedState - true = deafened
       * @param {{ playSound?: boolean }} [options]
       */
      applyGlobalAudioMute: (newMutedState, options = {}) => {
        const { playSound = true } = options;
        const state = get();

        const { isServerDeafened } = selectActiveServerVoiceModeration(state);
        if (!newMutedState && isServerDeafened) {
          return false;
        }
        if (state.isGlobalAudioMuted === newMutedState) {
          return true;
        }

        localStorage.setItem('audioMuted', JSON.stringify(newMutedState));

        if (voiceCallApi.socket) {
          voiceCallApi.socket.emit('audioState', {
            isEnabled: !newMutedState,
            isGlobalAudioMuted: newMutedState,
            userId: get().currentUserId,
          });
        }

        const normalizedUserId =
          state.currentUserId != null ? String(state.currentUserId) : null;

        set((prev) => {
          const newGlobalAudioStates = new Map(prev.participantGlobalAudioStates);
          if (normalizedUserId) {
            newGlobalAudioStates.set(normalizedUserId, newMutedState);
          }
          return {
            isGlobalAudioMuted: newMutedState,
            isAudioEnabled: !newMutedState,
            participantGlobalAudioStates: newGlobalAudioStates,
            participants: prev.participants.map((p) =>
              normalizedUserId && String(p.userId) === normalizedUserId
                ? { ...p, isGlobalAudioMuted: newMutedState, isAudioEnabled: !newMutedState }
                : p
            ),
          };
        });

        if (normalizedUserId && get().currentRoomId) {
          get().updateVoiceChannelParticipant(get().currentRoomId, normalizedUserId, {
            isGlobalAudioMuted: newMutedState,
            isAudioDisabled: newMutedState,
            isDeafened: newMutedState,
          });
        }

        if (voiceCallApi.socket) {
          voiceCallApi.socket.emit('globalAudioState', {
            userId: state.currentUserId,
            isGlobalAudioMuted: newMutedState,
          });
        }

        get().applyAllParticipantAudioRouting();
        get().applyAllScreenShareAudioPlayback();
        get().applyRemoteSoundpadVolumes();

        if (playSound) {
          if (newMutedState) {
            audioNotificationManager.playGlobalMutedSound().catch(() => {});
          } else {
            audioNotificationManager.playGlobalUnmutedSound().catch(() => {});
          }
        }

        notifyVoiceCallOverlaySync();
        return true;
      },

      // Переключение микрофона (Discord: unmute while deafened → also undeafen)
      toggleMute: async () => {
        const state = get();
        const newMutedState = !state.isMuted;

        const { isServerMuted, isServerDeafened } = selectActiveServerVoiceModeration(state);
        if (!newMutedState && isServerMuted) {
          return;
        }

        // Unmuting mic while headphones are off also turns headphones back on.
        if (!newMutedState && state.isGlobalAudioMuted) {
          if (isServerDeafened) {
            return;
          }
          get().applyGlobalAudioMute(false, { playSound: true });
        }

        await get().applyMicrophoneMute(newMutedState, { playSound: true });
      },
      
      applyRemoteSoundpadVolumes: () => {
        const state = get();
        state.soundpadAudioElements.forEach((audioElement, userId) => {
          if (audioElement) {
            audioElement.volume = getRemoteSoundpadPlaybackVolume(state, userId);
          }
        });
      },

      ensureSpatialListener: () => {
        const audioContext = get().audioContext;
        if (audioContext && audioContext.state !== 'closed') {
          ensureSpatialListener(audioContext);
        }
      },

      ensureParticipantSpatialPosition: (userId) => {
        if (!userId || get().participantSpatialPositions.has(userId)) return;

        const state = get();
        const remote = state.participants.filter(
          (p) => String(p.userId || p.id) !== String(state.currentUserId)
        );
        const index = remote.findIndex((p) => String(p.userId || p.id) === String(userId));
        const position =
          index >= 0
            ? defaultPositionForIndex(index, remote.length)
            : DEFAULT_SPATIAL_POSITION;

        set((s) => {
          const next = new Map(s.participantSpatialPositions);
          next.set(userId, position);
          return {
            participantSpatialPositions: next,
            spatialPositionsVersion: s.spatialPositionsVersion + 1,
          };
        });
      },

      assignDefaultSpatialPositions: () => {
        const state = get();
        const remote = state.participants.filter(
          (p) => String(p.userId || p.id) !== String(state.currentUserId)
        );
        if (!remote.length) return;

        const next = new Map(state.participantSpatialPositions);
        let changed = false;
        remote.forEach((participant, index) => {
          const userId = participant.userId || participant.id;
          if (!next.has(userId)) {
            next.set(userId, defaultPositionForIndex(index, remote.length));
            changed = true;
          }
        });

        if (changed) {
          set((s) => ({
            participantSpatialPositions: next,
            spatialPositionsVersion: s.spatialPositionsVersion + 1,
          }));
        }
      },

      ensureMasterOutputBus: () => {
        const state = get();
        const audioContext = state.audioContext;
        if (!audioContext || audioContext.state === 'closed') return null;

        const bus = ensureCallMasterOutputBus(audioContext, {
          masterGain: state.masterOutputGain,
          masterCompressor: state.masterOutputCompressor,
        });

        if (
          bus &&
          (bus.masterGain !== state.masterOutputGain ||
            bus.masterCompressor !== state.masterOutputCompressor)
        ) {
          set({
            masterOutputGain: bus.masterGain,
            masterOutputCompressor: bus.masterCompressor,
          });
        }

        return bus;
      },

      applyParticipantAudioRouting: (userId) => {
        const state = get();
        const audioElement = state.audioElements.get(userId);
        const gainNode = state.gainNodes.get(userId);
        const panner = state.pannerNodes.get(userId);
        const source = state.audioSources.get(userId);
        const audioContext = state.audioContext;
        if (!audioElement || !gainNode || !audioContext) return;

        const volume = getParticipantPlaybackGain(state, userId);
        const position =
          state.participantSpatialPositions.get(userId) || DEFAULT_SPATIAL_POSITION;
        const masterBus = get().ensureMasterOutputBus();
        const outputTarget = masterBus?.masterGain || audioContext.destination;

        if (panner) {
          applyPannerWorldPosition(panner, position.nx, position.ny);
        }

        if (source) {
          try {
            source.disconnect();
          } catch {
            // ignore
          }
          if (state.spatialAudioEnabled && panner) {
            try {
              panner.disconnect();
            } catch {
              // ignore
            }
            source.connect(panner);
            panner.connect(gainNode);
          } else {
            try {
              panner.disconnect();
            } catch {
              // ignore
            }
            source.connect(gainNode);
          }
        }

        audioElement.volume = 0;
        gainNode.gain.value = volume;
        try {
          gainNode.disconnect();
        } catch {
          // ignore
        }
        try {
          gainNode.connect(outputTarget);
        } catch {
          // ignore
        }
      },

      applyAllParticipantAudioRouting: () => {
        const state = get();
        state.audioElements.forEach((_, userId) => {
          if (typeof userId === 'string' && userId.startsWith('screen-share-audio-')) {
            return;
          }
          get().applyParticipantAudioRouting(userId);
        });
      },

      applyScreenShareAudioPlayback: (userId) => {
        if (userId == null) return;
        const normalizedUserId = String(userId);
        const state = get();
        const audioElement = state.audioElements.get(getScreenShareAudioKey(normalizedUserId));
        if (!audioElement) return;

        const volume = getScreenSharePlaybackVolume(state, normalizedUserId);
        audioElement.volume = volume;
        audioElement.muted = volume === 0;
      },

      applyAllScreenShareAudioPlayback: () => {
        const state = get();
        state.screenShareAudioUserIds.forEach((userId) => {
          get().applyScreenShareAudioPlayback(userId);
        });
      },

      cleanupScreenShareAudio: (userId) => {
        if (userId == null) return;
        const normalizedUserId = String(userId);
        const state = get();
        const screenShareAudioKey = getScreenShareAudioKey(normalizedUserId);
        const audioElement = state.audioElements.get(screenShareAudioKey);
        if (audioElement) {
          try {
            audioElement.pause();
            audioElement.srcObject = null;
            if (audioElement.parentNode) {
              audioElement.parentNode.removeChild(audioElement);
            }
          } catch (e) {
            console.warn('Error cleaning screen share audio element:', e);
          }
        }

        set((current) => {
          const newAudioElements = new Map(current.audioElements);
          newAudioElements.delete(screenShareAudioKey);
          const newScreenShareAudioUserIds = new Set(current.screenShareAudioUserIds);
          newScreenShareAudioUserIds.delete(normalizedUserId);
          const newShowVolumeSliders = new Map(current.showVolumeSliders);
          newShowVolumeSliders.delete(screenShareAudioKey);
          return {
            audioElements: newAudioElements,
            screenShareAudioUserIds: newScreenShareAudioUserIds,
            showVolumeSliders: newShowVolumeSliders,
          };
        });
      },

      setParticipantSpatialPosition: (userId, nx, ny) => {
        if (!userId) return;
        const nextPosition = clampNormFromCenter(nx, ny);

        set((state) => {
          const next = new Map(state.participantSpatialPositions);
          next.set(userId, nextPosition);
          return {
            participantSpatialPositions: next,
            spatialPositionsVersion: state.spatialPositionsVersion + 1,
          };
        });

        const panner = get().pannerNodes.get(userId);
        if (panner) {
          applyPannerWorldPosition(panner, nextPosition.nx, nextPosition.ny);
        }
        get().applyParticipantAudioRouting(userId);
      },

      toggleSpatialAudio: () => {
        const next = !get().spatialAudioEnabled;
        set({ spatialAudioEnabled: next });

        if (next) {
          get().ensureSpatialListener();
          get().assignDefaultSpatialPositions();
        }

        get().applyAllParticipantAudioRouting();
      },

      toggleSpatialAudioStage: (forceValue) => {
        const next =
          typeof forceValue === 'boolean' ? forceValue : !get().showSpatialAudioStage;
        set({ showSpatialAudioStage: next });
        if (next) {
          get().assignDefaultSpatialPositions();
        }
      },

      setupParticipantVoiceAudio: async (targetUserId, mediaStream) => {
        let state = get();
        let audioContext = state.audioContext;
        if (!audioContext || audioContext.state === 'closed') {
          audioContext = new (window.AudioContext || window.webkitAudioContext)({
            sampleRate: 48000,
            latencyHint: 'interactive',
          });
          set({ audioContext });
        }

        if (audioContext.state === 'suspended') {
          await audioContext.resume();
        }

        let audioElement = state.audioElements.get(targetUserId);
        if (!audioElement) {
          audioElement = document.createElement('audio');
          audioElement.autoplay = true;
          audioElement.playsInline = true;
          audioElement.controls = false;
          audioElement.muted = true;
          audioElement.style.display = 'none';
          document.body.appendChild(audioElement);
        }
        audioElement.srcObject = mediaStream;

        const oldSource = state.audioSources.get(targetUserId);
        if (oldSource) {
          try {
            oldSource.disconnect();
          } catch {
            // ignore
          }
        }

        let panner = state.pannerNodes.get(targetUserId);
        if (!panner) {
          panner = audioContext.createPanner();
          configureSpatialPanner(panner);
        }

        let gainNode = state.gainNodes.get(targetUserId);
        if (!gainNode) {
          gainNode = audioContext.createGain();
        }

        try {
          gainNode.disconnect();
        } catch {
          // ignore
        }

        const source = audioContext.createMediaStreamSource(mediaStream);
        source.connect(panner);
        panner.connect(gainNode);

        set((s) => {
          const newSources = new Map(s.audioSources);
          const newPanners = new Map(s.pannerNodes);
          const newGains = new Map(s.gainNodes);
          const newAudioElements = new Map(s.audioElements);
          const newUserVolumes = new Map(s.userVolumes);

          newSources.set(targetUserId, source);
          newPanners.set(targetUserId, panner);
          newGains.set(targetUserId, gainNode);
          newAudioElements.set(targetUserId, audioElement);
          if (!newUserVolumes.has(targetUserId)) {
            newUserVolumes.set(targetUserId, participantVolumeStorage.getVolume(targetUserId));
          }

          return {
            audioSources: newSources,
            pannerNodes: newPanners,
            gainNodes: newGains,
            audioElements: newAudioElements,
            userVolumes: newUserVolumes,
          };
        });

        if (get().spatialAudioEnabled) {
          get().ensureSpatialListener();
        }

        get().ensureParticipantSpatialPosition(targetUserId);
        get().applyParticipantAudioRouting(targetUserId);

        await applyLiveVoiceCallSettings(get());

        try {
          await audioElement.play();
          set({ audioBlocked: false });
        } catch (error) {
          console.warn('🔊 callStore: Voice playback blocked:', error);
          set({ audioBlocked: true });
          setTimeout(async () => {
            try {
              await audioElement.play();
              set({ audioBlocked: false });
            } catch (retryError) {
              console.error('🔊 callStore: Voice playback still blocked:', retryError);
            }
          }, 1000);
        }

        try {
          await get().initializeRemoteVAD(targetUserId, mediaStream, audioContext);
        } catch (vadError) {
          console.warn('[VAD] Failed to init remote VAD:', targetUserId, vadError);
        }
      },

      // Переключение мута для отдельного пользователя
      toggleUserMute: (peerId) => {
        const state = get();
        const audioElement = state.audioElements.get(peerId);
        const soundpadAudioElement = state.soundpadAudioElements.get(peerId);
        if (!audioElement && !soundpadAudioElement) return;

        const isCurrentlyMuted = state.userMutedStates.get(peerId) || false;
        const newIsMuted = !isCurrentlyMuted;

        if (newIsMuted) {
          const currentVolume = state.userVolumes.get(peerId) || 100;
          set((s) => {
            const newPreviousVolumes = new Map(s.previousVolumes);
            newPreviousVolumes.set(peerId, currentVolume);
            return { previousVolumes: newPreviousVolumes };
          });
        }

        set((s) => {
          const newUserMutedStates = new Map(s.userMutedStates);
          newUserMutedStates.set(peerId, newIsMuted);
          return { userMutedStates: newUserMutedStates };
        });

        get().applyParticipantAudioRouting(peerId);
        if (soundpadAudioElement) {
          soundpadAudioElement.volume = getRemoteSoundpadPlaybackVolume(get(), peerId);
        }
      },
      
      setParticipantVolume: (peerId, newVolume, userName, options = {}) => {
        const { persist = true } = options;
        const clamped = Math.max(0, Math.min(100, Math.round(newVolume)));
        const name = userName || resolveParticipantName(get(), peerId);
        if (persist) {
          participantVolumeStorage.setVolume(peerId, clamped, name);
        }

        set((s) => {
          const newUserVolumes = new Map(s.userVolumes);
          newUserVolumes.set(peerId, clamped);
          return { userVolumes: newUserVolumes };
        });

        const state = get();
        const audioElement = state.audioElements.get(peerId);
        const soundpadAudioElement = state.soundpadAudioElements.get(peerId);
        if (!audioElement && !soundpadAudioElement) {
          return;
        }

        get().applyParticipantAudioRouting(peerId);
        if (soundpadAudioElement) {
          soundpadAudioElement.volume = getRemoteSoundpadPlaybackVolume(get(), peerId);
        }

        if (clamped > 0 && state.userMutedStates.get(peerId)) {
          set((s) => {
            const newUserMutedStates = new Map(s.userMutedStates);
            newUserMutedStates.set(peerId, false);
            return { userMutedStates: newUserMutedStates };
          });
        } else if (clamped === 0 && !state.userMutedStates.get(peerId)) {
          set((s) => {
            const newUserMutedStates = new Map(s.userMutedStates);
            newUserMutedStates.set(peerId, true);
            return { userMutedStates: newUserMutedStates };
          });
        }
      },

      // Изменение громкости отдельного пользователя
      changeUserVolume: (peerId, newVolume) => {
        const state = get();
        const audioElement = state.audioElements.get(peerId);
        const soundpadAudioElement = state.soundpadAudioElements.get(peerId);
        if (!audioElement && !soundpadAudioElement) return;

        participantVolumeStorage.setVolume(
          peerId,
          newVolume,
          resolveParticipantName(state, peerId)
        );

        set((s) => {
          const newUserVolumes = new Map(s.userVolumes);
          newUserVolumes.set(peerId, newVolume);
          return { userVolumes: newUserVolumes };
        });

        get().applyParticipantAudioRouting(peerId);
        if (soundpadAudioElement) {
          soundpadAudioElement.volume = getRemoteSoundpadPlaybackVolume(get(), peerId);
        }

        // Если размутиваем через слайдер, обновляем состояние мута
        if (newVolume > 0 && state.userMutedStates.get(peerId)) {
          set((state) => {
            const newUserMutedStates = new Map(state.userMutedStates);
            newUserMutedStates.set(peerId, false);
            return { userMutedStates: newUserMutedStates };
          });
        } else if (newVolume === 0 && !state.userMutedStates.get(peerId)) {
          set((state) => {
            const newUserMutedStates = new Map(state.userMutedStates);
            newUserMutedStates.set(peerId, true);
            return { userMutedStates: newUserMutedStates };
          });
        }
      },
      
      // Переключение отображения слайдера громкости
      toggleVolumeSlider: (peerId) => {
        set((state) => {
          const newShowVolumeSliders = new Map(state.showVolumeSliders);
          const currentState = newShowVolumeSliders.get(peerId) || false;
          newShowVolumeSliders.set(peerId, !currentState);
          return { showVolumeSliders: newShowVolumeSliders };
        });
      },

      toggleScreenShareMute: (ownerUserId) => {
        if (ownerUserId == null) return;
        const normalizedUserId = String(ownerUserId);
        const state = get();

        const isCurrentlyMuted = state.screenShareMutedStates.get(normalizedUserId) || false;
        const newIsMuted = !isCurrentlyMuted;

        if (newIsMuted) {
          const currentVolume = state.screenShareVolumes.get(normalizedUserId) || 100;
          set((s) => {
            const newPreviousVolumes = new Map(s.previousScreenShareVolumes);
            newPreviousVolumes.set(normalizedUserId, currentVolume);
            return { previousScreenShareVolumes: newPreviousVolumes };
          });
        }

        set((s) => {
          const newMutedStates = new Map(s.screenShareMutedStates);
          newMutedStates.set(normalizedUserId, newIsMuted);
          return { screenShareMutedStates: newMutedStates };
        });

        get().applyScreenShareAudioPlayback(normalizedUserId);
      },

      changeScreenShareVolume: (ownerUserId, newVolume) => {
        if (ownerUserId == null) return;
        const normalizedUserId = String(ownerUserId);
        const state = get();
        const clamped = Math.max(0, Math.min(100, Math.round(newVolume)));

        set((s) => {
          const newVolumes = new Map(s.screenShareVolumes);
          newVolumes.set(normalizedUserId, clamped);
          return { screenShareVolumes: newVolumes };
        });

        if (clamped > 0 && state.screenShareMutedStates.get(normalizedUserId)) {
          set((s) => {
            const newMutedStates = new Map(s.screenShareMutedStates);
            newMutedStates.set(normalizedUserId, false);
            return { screenShareMutedStates: newMutedStates };
          });
        } else if (clamped === 0 && !state.screenShareMutedStates.get(normalizedUserId)) {
          set((s) => {
            const newMutedStates = new Map(s.screenShareMutedStates);
            newMutedStates.set(normalizedUserId, true);
            return { screenShareMutedStates: newMutedStates };
          });
        }

        get().applyScreenShareAudioPlayback(normalizedUserId);
      },

      toggleScreenShareVolumeSlider: (ownerUserId) => {
        if (ownerUserId == null) return;
        const sliderKey = getScreenShareAudioKey(ownerUserId);
        set((state) => {
          const newShowVolumeSliders = new Map(state.showVolumeSliders);
          const currentState = newShowVolumeSliders.get(sliderKey) || false;
          newShowVolumeSliders.set(sliderKey, !currentState);
          return { showVolumeSliders: newShowVolumeSliders };
        });
      },
      
      // Headphones / deafen (Discord):
      // - deafen → also mute mic
      // - undeafen → do NOT unmute mic (mic stays muted until user enables it)
      // - unmute mic while deafened → also undeafen (see toggleMute)
      toggleGlobalAudio: async () => {
        const state = get();
        const newMutedState = !state.isGlobalAudioMuted;

        const applied = get().applyGlobalAudioMute(newMutedState, { playSound: true });
        if (!applied) {
          return;
        }

        if (newMutedState && !get().isMuted) {
          await get().applyMicrophoneMute(true, { playSound: false });
        }
      },
      
      // Переключение шумоподавления
      toggleNoiseSuppression: async () => {
        try {
          const state = get();
          if (!state.noiseSuppressionManager || !state.noiseSuppressionManager.isInitialized()) {
            console.error('Noise suppression not initialized');
            return false;
          }

          const newState = !state.isNoiseSuppressed;
          let success = false;

          if (newState) {
            success = await state.noiseSuppressionManager.enable(state.noiseSuppressionMode);
          } else {
            success = await state.noiseSuppressionManager.disable();
          }

          if (success) {
            set({ isNoiseSuppressed: newState });
            localStorage.setItem('noiseSuppression', JSON.stringify(newState));
            
            // Обновляем состояние микрофона для обработанного трека
            applyVoiceActivationTransmissionFromDetector(get());
            
            // Обновляем трек в LiveKit через unpublishTrack и publishTrack
            const room = voiceCallApi.getRoom();
            if (room) {
              const localParticipant = room.localParticipant;
              let trackToPublish = null;

              if (usesInAppSoundpad()) {
                trackToPublish = await refreshInAppMixedPublishTrack(state, newState);
              } else if (newState) {
                // При включении шумоподавления используем обработанный трек
                const processedStream = state.noiseSuppressionManager.getProcessedStream();
                if (processedStream) {
                  trackToPublish = processedStream.getAudioTracks()[0];
                }
              } else {
                // При отключении шумоподавления используем оригинальный трек из localStream
                // Это гарантирует, что мы используем активный трек из getUserMedia
                if (state.localStream) {
                  const originalTrack = state.localStream.getAudioTracks()[0];
                  if (originalTrack && originalTrack.readyState === 'live') {
                    trackToPublish = originalTrack;
                    console.log('Using original track from localStream for LiveKit, readyState:', originalTrack.readyState);
                  } else {
                    console.warn('Original track from localStream is not live (readyState:', originalTrack?.readyState, '), trying noise suppression manager');
                    // Fallback на оригинальный поток из noiseSuppressionManager
                    const originalStream = state.noiseSuppressionManager.getOriginalStream();
                    if (originalStream) {
                      const managerOriginalTrack = originalStream.getAudioTracks()[0];
                      if (managerOriginalTrack && managerOriginalTrack.readyState === 'live') {
                        trackToPublish = managerOriginalTrack;
                        console.log('Using original track from noiseSuppressionManager');
                      } else {
                        // Последний fallback - обработанный поток (passthrough)
                        const processedStream = state.noiseSuppressionManager.getProcessedStream();
                        if (processedStream) {
                          trackToPublish = processedStream.getAudioTracks()[0];
                          console.log('Using processed stream as fallback');
                        }
                      }
                    } else {
                      // Последний fallback - обработанный поток (passthrough)
                      const processedStream = state.noiseSuppressionManager.getProcessedStream();
                      if (processedStream) {
                        trackToPublish = processedStream.getAudioTracks()[0];
                        console.log('Using processed stream as fallback (no original stream)');
                      }
                    }
                  }
                } else {
                  console.warn('localStream not available, trying noise suppression manager');
                  // Fallback на оригинальный поток из noiseSuppressionManager
                  const originalStream = state.noiseSuppressionManager.getOriginalStream();
                  if (originalStream) {
                    const originalTrack = originalStream.getAudioTracks()[0];
                    if (originalTrack && originalTrack.readyState === 'live') {
                      trackToPublish = originalTrack;
                      console.log('Using original track from noiseSuppressionManager');
                    } else {
                      // Последний fallback - обработанный поток (passthrough)
                      const processedStream = state.noiseSuppressionManager.getProcessedStream();
                      if (processedStream) {
                        trackToPublish = processedStream.getAudioTracks()[0];
                        console.log('Using processed stream as fallback');
                      }
                    }
                  } else {
                    // Последний fallback - обработанный поток (passthrough)
                    const processedStream = state.noiseSuppressionManager.getProcessedStream();
                    if (processedStream) {
                      trackToPublish = processedStream.getAudioTracks()[0];
                      console.log('Using processed stream as final fallback');
                    }
                  }
                }
              }
              
              if (trackToPublish) {
                try {
                  const wasMuted = state.isMuted;
                  
                  // Получаем существующую публикацию микрофона
                  const microphonePublication = localParticipant.getTrackPublication('microphone');
                  
                  if (microphonePublication && microphonePublication.track) {
                    // Используем replaceTrack на существующем треке (предотвращает утечки памяти)
                    console.log('Replacing existing microphone track using replaceTrack');
                    await microphonePublication.track.replaceTrack(trackToPublish);
                    console.log('LiveKit track replaced with noise suppression:', newState, 'track readyState:', trackToPublish.readyState);
                  } else {
                    // Если публикации нет, публикуем новый трек
                    console.log('No existing microphone publication, publishing new track');
                    await localParticipant.setMicrophoneEnabled(false);
                    await localParticipant.publishTrack(trackToPublish, {
                      source: Track.Source.Microphone,
                      name: 'microphone'
                    });
                    console.log('LiveKit track published with noise suppression:', newState, 'track readyState:', trackToPublish.readyState);
                  }
                  
                  // Восстанавливаем публикацию и voice activation
                  await localParticipant.setMicrophoneEnabled(!wasMuted);
                  applyVoiceActivationTransmissionFromDetector(get());
                } catch (error) {
                  console.warn('Failed to replace LiveKit track:', error);
                  // В случае ошибки просто включаем микрофон обратно
                  await localParticipant.setMicrophoneEnabled(!state.isMuted);
                }
              } else {
                console.warn('No track available to publish in LiveKit');
              }
            }
            
            return true;
          }
          
          return false;
        } catch (error) {
          console.error('Error toggling noise suppression:', error);
          return false;
        }
      },
      
      // Изменение режима шумоподавления
      changeNoiseSuppressionMode: async (mode) => {
        try {
          const state = get();
          if (!state.noiseSuppressionManager || !state.noiseSuppressionManager.isInitialized()) {
            console.error('Noise suppression not initialized');
            return false;
          }

          // Если шумоподавление включено, переключаем режим
          if (state.isNoiseSuppressed) {
            // Сначала отключаем текущий режим
            await state.noiseSuppressionManager.disable();
            // Затем включаем новый режим
            const success = await state.noiseSuppressionManager.enable(mode);
            if (success) {
              set({ noiseSuppressionMode: mode });
              
              // Обновляем трек в LiveKit
              const room = voiceCallApi.getRoom();
              if (room) {
                const localParticipant = room.localParticipant;
                let newTrack = null;
                if (usesInAppSoundpad()) {
                  newTrack = await refreshInAppMixedPublishTrack(state, true);
                } else {
                  const processedStream = state.noiseSuppressionManager.getProcessedStream();
                  newTrack = processedStream?.getAudioTracks()[0] ?? null;
                }
                if (newTrack) {
                  try {
                    const wasMuted = state.isMuted;
                    const microphonePublication = localParticipant.getTrackPublication('microphone');

                    if (microphonePublication && microphonePublication.track) {
                      console.log('Replacing existing microphone track with new noise suppression mode using replaceTrack');
                      await microphonePublication.track.replaceTrack(newTrack);
                      console.log('LiveKit track replaced with new noise suppression mode:', mode);
                    } else {
                      console.log('No existing microphone publication, publishing new track');
                      await localParticipant.setMicrophoneEnabled(false);
                      await localParticipant.publishTrack(newTrack, {
                        source: Track.Source.Microphone,
                        name: 'microphone',
                      });
                      console.log('LiveKit track published with new noise suppression mode:', mode);
                    }

                    await localParticipant.setMicrophoneEnabled(!wasMuted);
                    applyVoiceActivationTransmissionFromDetector(get());
                  } catch (error) {
                    console.warn('Failed to replace LiveKit track:', error);
                    await localParticipant.setMicrophoneEnabled(!state.isMuted);
                    applyVoiceActivationTransmissionFromDetector(get());
                  }
                }
              }
              
              return true;
            }
            return false;
          } else {
            // Если шумоподавление выключено, просто сохраняем режим
            set({ noiseSuppressionMode: mode });
            return true;
          }
        } catch (error) {
          console.error('Error changing noise suppression mode:', error);
          return false;
        }
      },
      
      _leaveRoomCore: async () => {
        const state = get();

        if (!state.currentRoomId && !voiceCallApi.room) {
          return;
        }

        const roomIdToLeave = state.currentRoomId || voiceCallApi.roomId;
        console.log('leaveRoom: Leaving room', roomIdToLeave);

        if (roomIdToLeave) {
          get().clearVoiceChannelParticipants(roomIdToLeave);
          if (state.currentUserId) {
            get().removeVoiceChannelParticipant(roomIdToLeave, state.currentUserId);
          }
        }

        if (state.localStream) {
          state.localStream.getTracks().forEach((track) => track.stop());
        }

        if (state.noiseSuppressionManager) {
          state.noiseSuppressionManager.cleanup();
        }

        get().cleanupAllVAD();

        state.audioElements.forEach((audioElement) => {
          try {
            audioElement.pause();
            audioElement.srcObject = null;
            if (audioElement.parentNode) {
              audioElement.parentNode.removeChild(audioElement);
            }
          } catch (e) {
            console.warn('Error removing audio element:', e);
          }
        });

        state.soundpadAudioElements.forEach((audioElement) => {
          try {
            audioElement.pause();
            audioElement.srcObject = null;
            if (audioElement.parentNode) {
              audioElement.parentNode.removeChild(audioElement);
            }
          } catch (e) {
            console.warn('Error removing soundpad audio element:', e);
          }
        });

        state.audioSources.forEach((audioSource) => {
          try {
            audioSource.disconnect();
          } catch (e) {
            console.warn('Error disconnecting audio source:', e);
          }
        });

        state.pannerNodes.forEach((pannerNode) => {
          try {
            pannerNode.disconnect();
          } catch (e) {
            console.warn('Error disconnecting panner node:', e);
          }
        });

        state.gainNodes.forEach((gainNode) => {
          try {
            gainNode.disconnect();
          } catch (e) {
            console.warn('Error disconnecting gain node:', e);
          }
        });

        disconnectCallMasterOutputBus({
          masterGain: state.masterOutputGain,
          masterCompressor: state.masterOutputCompressor,
        });

        if (state.audioContext && state.audioContext.state !== 'closed') {
          await state.audioContext.close();
        }

        await voiceCallApi.leaveRoom();

        set({
          isInCall: false,
          currentRoomId: null,
          currentCallServerId: null,
          currentCall: null,
          callOnlyVoiceChannels: new Map(),
          participants: [],
          participantMuteStates: new Map(),
          participantAudioStates: new Map(),
          participantGlobalAudioStates: new Map(),
          participantVideoStates: new Map(),
          participantSpeakingStates: new Map(),
          userVolumes: new Map(),
          userMutedStates: new Map(),
          showVolumeSliders: new Map(),
          screenShareVolumes: new Map(),
          screenShareMutedStates: new Map(),
          previousScreenShareVolumes: new Map(),
          screenShareAudioUserIds: new Set(),
          gainNodes: new Map(),
          audioElements: new Map(),
          audioSources: new Map(),
          pannerNodes: new Map(),
          soundpadAudioElements: new Map(),
          spatialAudioEnabled: false,
          showSpatialAudioStage: false,
          participantSpatialPositions: new Map(),
          spatialPositionsVersion: 0,
          previousVolumes: new Map(),
          peerIdToUserIdMap: new Map(),
          remoteScreenShares: new Map(),
          isScreenShareTransitioning: false,
          screenShareSessionId: 0,
          localScreenTrackId: null,
          localScreenTrackPublishedHandler: null,
          localCameraTrackPublishedHandler: null,
          localStream: null,
          noiseSuppressionManager: null,
          audioContext: null,
          masterOutputGain: null,
          masterOutputCompressor: null,
        });

        console.log('leaveRoom: Left room successfully, connection preserved');
        notifyVoiceCallOverlaySync();
      },

      // Быстрый выход из комнаты без закрытия соединения (для переключения между каналами)
      leaveRoom: async () => {
        desiredVoiceRoom = null;
        bumpVoiceJoinGeneration();
        return enqueueVoiceJoin(async () => {
          try {
            await get()._leaveRoomCore();
          } catch (error) {
            console.error('Failed to leave room:', error);
            throw error;
          }
        });
      },
      
      // Завершение звонка
      endCall: () => {
        desiredVoiceRoom = null;
        bumpVoiceJoinGeneration();
        return enqueueVoiceJoin(() => get()._endCallCore());
      },

      _endCallCore: async () => {
        const endedChannelId = normalizeChannelId(get().currentRoomId);
        try {
          const state = get();
          
          // Очищаем voiceChannelParticipants для текущего канала
          if (state.currentRoomId) {
            get().clearVoiceChannelParticipants(state.currentRoomId);
            console.log('📢 Cleared voice channel participants for:', state.currentRoomId);
          }
          
          // Очищаем обработчики событий
          voiceCallApi.off('peerJoined');
          voiceCallApi.off('peerLeft');
          voiceCallApi.off('peerMuteStateChanged');
          voiceCallApi.off('peerAudioStateChanged');
          voiceCallApi.off('trackSubscribed');
          voiceCallApi.off('peerVideoStateChanged');
          voiceCallApi.off('newProducer');
          voiceCallApi.off('producerClosed');
          voiceCallApi.off('globalAudioStateChanged');
          voiceCallApi.off('voiceServerDisconnected');
          voiceCallApi.off('voiceServerReconnected');
          voiceCallApi.off('roomDisconnected');
          voiceCallApi.off('roomReconnected');
          
          // Очищаем socket обработчики
          if (voiceCallApi.socket) {
            voiceCallApi.socket.off('globalAudioState');
            voiceCallApi.socket.off('globalMuteState');
            voiceCallApi.socket.off('speakingStateChanged');
          }
          
          if (state.localStream) {
            state.localStream.getTracks().forEach(track => track.stop());
          }
          
          // Очистка шумоподавления
          if (state.noiseSuppressionManager) {
            state.noiseSuppressionManager.cleanup();
          }
          
          // Очистка всех Voice Activity Detectors
          get().cleanupAllVAD();
          
          if (state.sendTransport) {
            state.sendTransport.close();
          }
          
          if (state.recvTransport) {
            state.recvTransport.close();
          }
          
          state.consumers.forEach(consumer => consumer.close());
          state.producers.forEach(producer => producer.close());
          
          state.audioSources.forEach((audioSource) => {
            try {
              audioSource.disconnect();
            } catch (e) {
              console.warn('Error disconnecting audio source:', e);
            }
          });

          state.pannerNodes.forEach((pannerNode) => {
            try {
              pannerNode.disconnect();
            } catch (e) {
              console.warn('Error disconnecting panner node:', e);
            }
          });

          state.gainNodes.forEach(gainNode => {
            try {
              gainNode.disconnect();
            } catch (e) {
              console.warn('Error disconnecting gain node:', e);
            }
          });
          
          state.audioElements.forEach(audioElement => {
            try {
              audioElement.pause();
              audioElement.srcObject = null;
              if (audioElement.parentNode) {
                audioElement.parentNode.removeChild(audioElement);
              }
            } catch (e) {
              console.warn('Error removing audio element:', e);
            }
          });

          state.soundpadAudioElements.forEach((audioElement) => {
            try {
              audioElement.pause();
              audioElement.srcObject = null;
              if (audioElement.parentNode) {
                audioElement.parentNode.removeChild(audioElement);
              }
            } catch (e) {
              console.warn('Error removing soundpad audio element:', e);
            }
          });

          disconnectCallMasterOutputBus({
            masterGain: state.masterOutputGain,
            masterCompressor: state.masterOutputCompressor,
          });

          if (state.audioContext && state.audioContext.state !== 'closed') {
            await state.audioContext.close();
          }
          
          // Воспроизводим звук отключения для самого пользователя
          audioNotificationManager.playUserLeftSound().catch(error => {
            console.warn('Failed to play user left sound for self:', error);
          });
          
          await voiceCallApi.disconnect();
          
          set({
            isConnected: false,
            isInCall: false,
            currentRoomId: null,
            currentCall: null,
            currentCallServerId: null,
            callOnlyVoiceChannels: new Map(),
            participants: [],
            participantMuteStates: new Map(),
            participantAudioStates: new Map(),
            participantGlobalAudioStates: new Map(),
            participantVideoStates: new Map(),
            userVolumes: new Map(),
            userMutedStates: new Map(),
            showVolumeSliders: new Map(),
            screenShareVolumes: new Map(),
            screenShareMutedStates: new Map(),
            previousScreenShareVolumes: new Map(),
            screenShareAudioUserIds: new Set(),
            gainNodes: new Map(),
            audioElements: new Map(),
            audioSources: new Map(),
            pannerNodes: new Map(),
            soundpadAudioElements: new Map(),
            spatialAudioEnabled: false,
            showSpatialAudioStage: false,
            participantSpatialPositions: new Map(),
            spatialPositionsVersion: 0,
            previousVolumes: new Map(),
            peerIdToUserIdMap: new Map(),
            device: null,
            sendTransport: null,
            recvTransport: null,
            producers: new Map(),
            consumers: new Map(),
            localStream: null,
            noiseSuppressionManager: null,
            audioContext: null,
            masterOutputGain: null,
            masterOutputCompressor: null,
            connecting: false,
            isScreenShareTransitioning: false,
            screenShareSessionId: 0,
            localScreenTrackId: null,
            localScreenTrackPublishedHandler: null,
            localCameraTrackPublishedHandler: null
          });
          
          console.log('Call ended successfully');
          notifyVoiceCallOverlaySync();
          if (endedChannelId && typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('voiceCallEnded', { detail: { channelId: endedChannelId } })
            );
          }
        } catch (error) {
          console.error('Failed to end call:', error);
          set({
            error: error.message,
            isInCall: false,
            currentRoomId: null,
            currentCall: null,
            currentCallServerId: null,
            callOnlyVoiceChannels: new Map(),
          });
          notifyVoiceCallOverlaySync();
          if (endedChannelId && typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('voiceCallEnded', { detail: { channelId: endedChannelId } })
            );
          }
        }
      },
      
      restoreCallAudioSink: () => {
        if (typeof HTMLMediaElement.prototype.setSinkId !== 'function') {
          return;
        }

        get().audioElements.forEach((element) => {
          element.setSinkId('').catch(() => {});
        });
      },

      // Демонстрация экрана
      startScreenShare: async () => {
        if (get().isScreenShareTransitioning) {
          console.log('Screen share transition already in progress, skipping start');
          return;
        }

        set({ isScreenShareTransitioning: true });
        let preCapturedStream = null;
        let selectedSource = null;
        try {
          const state = get();
          const screenShareSessionId = Date.now();
          let includeAudio = true;
          set({ screenShareSessionId });

          if (window.electronAPI?.chooseScreenSource) {
            selectedSource = await window.electronAPI.chooseScreenSource();
            if (!selectedSource) {
              throw new Error('Screen sharing cancelled by user');
            }
            includeAudio = Boolean(selectedSource.captureAudio);

            // Capture immediately while Electron still has the picker selection.
            preCapturedStream = await voiceCallApi.acquireScreenShareStream(includeAudio, {
              sourceId: selectedSource.id,
              sourceType: selectedSource.type,
              processPid: selectedSource.processPid,
              excludeSelfPid: selectedSource.excludeSelfPid,
              resolution: selectedSource.resolution || '720p',
              frameRate: selectedSource.frameRate ?? selectedSource.fps ?? 30,
            });
          }

          const includeCamera = Boolean(selectedSource?.includeCamera);
          const hadVideoBeforeShare = state.isVideoEnabled;
          const screenShareResolution = saveScreenShareResolution(
            selectedSource?.resolution || '720p',
          );
          const screenShareFps = saveScreenShareFps(
            selectedSource?.frameRate ?? selectedSource?.fps ?? 30,
          );

          // Stop previous share only after we already own a fresh capture stream.
          if (state.isScreenSharing) {
            await get().stopScreenShare();
          }

          set({
            cameraStartedWithScreenShare: includeCamera && !hadVideoBeforeShare,
          });

          console.log('Starting screen share via LiveKit...', {
            includeAudio,
            includeCamera,
            resolution: screenShareResolution,
            fps: screenShareFps,
            preCaptured: Boolean(preCapturedStream),
          });

          await voiceCallApi.setScreenShareEnabled(true, {
            includeAudio,
            screenStream: preCapturedStream,
            captureOptions: selectedSource ? {
              sourceId: selectedSource.id,
              sourceType: selectedSource.type,
              processPid: selectedSource.processPid,
              excludeSelfPid: selectedSource.excludeSelfPid,
              resolution: screenShareResolution,
              frameRate: screenShareFps,
            } : {
              resolution: screenShareResolution,
              frameRate: screenShareFps,
            },
          });
          
          // Get the screen share stream from LiveKit room
          const room = voiceCallApi.getRoom();
          if (room) {
            if (state.localScreenTrackPublishedHandler) {
              room.off(RoomEvent.LocalTrackPublished, state.localScreenTrackPublishedHandler);
            }

            // Listen for local track published event to get the stream
            const handleLocalTrackPublished = (publication) => {
              // Check if it's a screen share track
              const isScreenShare = publication.source === 'screen_share' || 
                                   publication.source === 2; // Track.Source.ScreenShare = 2
              
              const isActiveTrack = publication.track?.mediaStreamTrack?.readyState !== 'ended';

              if (isScreenShare && publication.track && isActiveTrack) {
                const localScreenTrackId = publication.track.mediaStreamTrack?.id || publication.track.sid;
                const stream = new MediaStream([publication.track.mediaStreamTrack]);
                set({
                  screenShareStream: stream,
                  isScreenSharing: true,
                  localScreenTrackId
                });
                
                // Handle track ended
                publication.track.on('ended', () => {
                  console.log('Screen sharing stopped by user');
                  const currentState = get();
                  // Guard by session id to ignore stale ended events from previous shares.
                  if (
                    currentState.screenShareSessionId === screenShareSessionId &&
                    currentState.localScreenTrackId === localScreenTrackId
                  ) {
                    get().stopScreenShare();
                  } else {
                    console.log('Ignoring stale screen-share ended event:', {
                      localScreenTrackId,
                      callbackSessionId: screenShareSessionId,
                      currentSessionId: currentState.screenShareSessionId
                    });
                  }
                });
              }
            };
            
            // Check if screen share track already exists
            room.localParticipant.videoTrackPublications.forEach(publication => {
              const isScreenShare = publication.source === 'screen_share' || 
                                   publication.source === 2;
              if (isScreenShare && publication.track) {
                handleLocalTrackPublished(publication);
              }
            });
            
            // Listen for new screen share tracks
            room.on(RoomEvent.LocalTrackPublished, handleLocalTrackPublished);
            set({ localScreenTrackPublishedHandler: handleLocalTrackPublished });
          }
          
          set({ isScreenSharing: true });

          set({
            screenShareCaptureOptions: selectedSource
              ? {
                  sourceId: selectedSource.id,
                  sourceType: selectedSource.type,
                  processPid: selectedSource.processPid,
                  excludeSelfPid: selectedSource.excludeSelfPid,
                  resolution: screenShareResolution,
                  frameRate: screenShareFps,
                }
              : {
                  resolution: screenShareResolution,
                  frameRate: screenShareFps,
                },
            screenShareAudioEnabled: includeAudio,
          });

          if (includeCamera && !get().isVideoEnabled) {
            await get().startVideo();
          }

        } catch (error) {
          if (preCapturedStream) {
            preCapturedStream.getTracks().forEach((track) => {
              try {
                track.stop();
              } catch {
                /* ignore */
              }
            });
          }

          console.error('Error starting screen share:', error);
          
          // Проверяем, является ли это отменой пользователем
          const isCancelled = error.message && (
            error.message.includes('отменена') || 
            error.message.includes('cancelled') ||
            error.message.includes('canceled') ||
            error.message.includes('Permission denied') ||
            error.name === 'NotAllowedError' ||
            error.name === 'AbortError'
          );
          
          set({ isScreenSharing: false });
          
          // Показываем ошибку только если это не отмена пользователем
          if (!isCancelled) {
            set({ error: 'Failed to start screen sharing: ' + error.message });
          } else {
            console.log('Screen sharing cancelled by user');
          }
        } finally {
          set({ isScreenShareTransitioning: false });
        }
      },

      stopScreenShare: async () => {
        if (get().isScreenShareTransitioning) {
          console.log('Screen share transition already in progress, skipping stop');
          return;
        }

        set({ isScreenShareTransitioning: true });
        console.log('Stopping screen sharing...');

        try {
          const state = get();
          const room = voiceCallApi.getRoom();

          if (room && state.localScreenTrackPublishedHandler) {
            room.off(RoomEvent.LocalTrackPublished, state.localScreenTrackPublishedHandler);
          }
          
          get().restoreCallAudioSink();

          // Use LiveKit API to stop screen share
          await voiceCallApi.setScreenShareEnabled(false);

          // Очищаем состояние
          set({
            screenShareSessionId: 0,
            localScreenTrackId: null,
            screenShareStream: null,
            isScreenSharing: false,
            localScreenTrackPublishedHandler: null
          });

          const { cameraStartedWithScreenShare, isVideoEnabled } = get();
          if (cameraStartedWithScreenShare && isVideoEnabled) {
            await get().stopVideo();
          }
          set({ cameraStartedWithScreenShare: false });
          set({
            screenShareCaptureOptions: null,
            screenShareAudioEnabled: false,
          });

          console.log('Screen sharing stopped successfully');
        } catch (error) {
          console.error('Error stopping screen share:', error);
          set({ error: 'Failed to stop screen sharing: ' + error.message });
        } finally {
          set({ isScreenShareTransitioning: false });
        }
      },

      toggleScreenShare: async () => {
        console.log('toggleScreenShare called');
        const state = get();
        if (state.isScreenShareTransitioning) {
          console.log('toggleScreenShare ignored: transition in progress');
          return;
        }
        console.log('Current state:', { isScreenSharing: state.isScreenSharing, sendTransport: !!state.sendTransport });
        if (state.isScreenSharing) {
          console.log('Stopping screen share...');
          await get().stopScreenShare();
          console.log('After stopScreenShare, state:', { 
            isScreenSharing: get().isScreenSharing, 
            screenShareStream: get().screenShareStream 
          });
        } else {
          console.log('Starting screen share...');
          await get().startScreenShare();
        }
      },

      changeScreenShareSource: async () => {
        if (!get().isScreenSharing) {
          await get().startScreenShare();
          return;
        }
        await get().startScreenShare();
      },

      toggleScreenShareAudio: async () => {
        const state = get();
        if (!state.isScreenSharing || state.isScreenShareTransitioning) {
          return;
        }

        const nextAudioEnabled = !state.screenShareAudioEnabled;
        set({ isScreenShareTransitioning: true });

        try {
          if (!nextAudioEnabled) {
            await voiceCallApi.unpublishScreenShareAudio();
            set({ screenShareAudioEnabled: false });
            return;
          }

          const captureOptions = state.screenShareCaptureOptions || {};
          if (window.electronAPI?.armScreenCapture) {
            await window.electronAPI.armScreenCapture({ captureAudio: true });
          }

          const stream = await voiceCallApi.acquireScreenShareStream(true, captureOptions);
          await voiceCallApi.setScreenShareEnabled(true, {
            includeAudio: true,
            screenStream: stream,
            captureOptions,
          });
          set({ screenShareAudioEnabled: true });
        } catch (error) {
          console.error('Error toggling screen share audio:', error);
          set({ error: 'Не удалось переключить звук демонстрации: ' + error.message });
        } finally {
          set({ isScreenShareTransitioning: false });
        }
      },

      // Включение/выключение вебкамеры
      toggleVideo: async () => {
        console.log('🎥🎥🎥 toggleVideo called in callStore');
        const state = get();
        console.log('🎥 Current state:', { isVideoEnabled: state.isVideoEnabled, sendTransport: !!state.sendTransport });
        if (state.isVideoEnabled) {
          console.log('🎥 Stopping video...');
          await get().stopVideo();
        } else {
          console.log('🎥 Starting video...');
          await get().startVideo();
        }
      },

      // Включение вебкамеры
      startVideo: async () => {
        console.log('🎥🎥🎥 startVideo called');
        try {
          const state = get();
          console.log('🎥 startVideo state check:', { currentUserId: state.currentUserId });

          console.log('Enabling camera via LiveKit...');
          
          // Use LiveKit API to enable camera
          await voiceCallApi.setCameraEnabled(true);
          
          // Get the camera stream from LiveKit room
          const room = voiceCallApi.getRoom();
          if (room) {
            if (state.localCameraTrackPublishedHandler) {
              room.off(RoomEvent.LocalTrackPublished, state.localCameraTrackPublishedHandler);
            }

            // Listen for local track published event to get the stream
            const handleLocalTrackPublished = (publication) => {
              // Check if it's a camera track
              const isCamera = publication.source === 'camera' || 
                              publication.source === 1; // Track.Source.Camera = 1
              
              const isActiveTrack = publication.track?.mediaStreamTrack?.readyState !== 'ended';

              if (isCamera && publication.track && isActiveTrack) {
                const stream = new MediaStream([publication.track.mediaStreamTrack]);
                set({ cameraStream: stream, isVideoEnabled: true });
                
                // Обновляем отдельное состояние веб-камеры для текущего пользователя
                set((state) => {
                  const newVideoStates = new Map(state.participantVideoStates);
                  newVideoStates.set(state.currentUserId, true);
                  const currentUserId = String(state.currentUserId);
                  return {
                    participantVideoStates: newVideoStates,
                    participants: state.participants.map((participant) =>
                      String(participant.userId) === currentUserId
                        ? { ...participant, isVideoEnabled: true, videoStream: stream }
                        : participant
                    ),
                  };
                });

                const { currentRoomId, currentUserId } = get();
                if (currentRoomId && currentUserId) {
                  get().updateVoiceChannelParticipant(currentRoomId, currentUserId, {
                    isVideoEnabled: true,
                    videoStream: stream,
                  });
                }
                
                // Handle track ended
                publication.track.on('ended', () => {
                  console.log('Video track ended');
                  get().stopVideo();
                });
              }
            };
            
            // Check if camera track already exists
            room.localParticipant.videoTrackPublications.forEach(publication => {
              const isCamera = publication.source === 'camera' || 
                              publication.source === 1;
              if (isCamera && publication.track) {
                handleLocalTrackPublished(publication);
              }
            });
            
            // Listen for new camera tracks
            room.on(RoomEvent.LocalTrackPublished, handleLocalTrackPublished);
            set({ localCameraTrackPublishedHandler: handleLocalTrackPublished });
          }
          
          set({ isVideoEnabled: true });

        } catch (error) {
          console.error('Error starting video:', error);
          set({ error: 'Failed to start video: ' + error.message });
        }
      },

      // Выключение вебкамеры
      stopVideo: async () => {
        console.log('🎥🎥🎥 STOP VIDEO START 🎥🎥🎥');
        try {
          const state = get();
          const room = voiceCallApi.getRoom();
          if (room && state.localCameraTrackPublishedHandler) {
            room.off(RoomEvent.LocalTrackPublished, state.localCameraTrackPublishedHandler);
          }
        console.log('🎥 Current state before stop:', {
          isVideoEnabled: state.isVideoEnabled,
          hasVideoProducer: !!state.videoProducer,
          hasCameraStream: !!state.cameraStream,
          hasAudioStream: !!state.audioStream,
          hasLocalStream: !!state.localStream,
          producersCount: state.producers.size,
          producersKeys: Array.from(state.producers.keys())
        });
        
        // 🔍 ДЕТАЛЬНАЯ ДИАГНОСТИКА АУДИО ДО ОСТАНОВКИ ВЕБКАМЕРЫ
        console.log('🔍🔍🔍 АУДИО ДИАГНОСТИКА ДО ОСТАНОВКИ ВЕБКАМЕРЫ 🔍🔍🔍');
        
        // Проверяем audio producers ДО остановки
        const audioProducersBefore = Array.from(state.producers.values()).filter(p => p.kind === 'audio');
        console.log('🔍 Audio producers ДО остановки вебкамеры:', audioProducersBefore.length);
        audioProducersBefore.forEach(producer => {
          console.log('🔍 Audio producer ДО:', {
            id: producer.id,
            kind: producer.kind,
            closed: producer.closed,
            paused: producer.paused,
            appData: producer.appData
          });
        });
        
        // Проверяем audio consumers ДО остановки
        const audioConsumersBefore = Array.from(state.consumers.values()).filter(c => c.kind === 'audio');
        console.log('🔍 Audio consumers ДО остановки вебкамеры:', audioConsumersBefore.length);
        audioConsumersBefore.forEach(consumer => {
          console.log('🔍 Audio consumer ДО:', {
            id: consumer.id,
            kind: consumer.kind,
            closed: consumer.closed,
            paused: consumer.paused,
            producerPaused: consumer.producerPaused,
            producerId: consumer.producer ? consumer.producer.id : 'NO_PRODUCER',
            producerClosed: consumer.producer ? consumer.producer.closed : 'NO_PRODUCER',
            producerPausedState: consumer.producer ? consumer.producer.paused : 'NO_PRODUCER'
          });
        });
          
          // Use LiveKit API to disable camera
          try {
            await voiceCallApi.setCameraEnabled(false);
            console.log('🎥 Camera disabled via LiveKit');
          } catch (error) {
            console.log('🎥 stopVideo: setCameraEnabled failed:', error.message);
          }


          // Останавливаем поток вебкамеры (он содержит только видео треки)
          if (state.cameraStream) {
            console.log('🎥 Stopping camera stream tracks');
            const tracks = state.cameraStream.getTracks();
            console.log('🎥 Camera stream tracks count:', tracks.length);
            tracks.forEach(track => {
              console.log('🎥 Stopping camera track:', track.label, 'kind:', track.kind, 'enabled:', track.enabled);
              track.stop();
            });
            console.log('🎥 Camera stream tracks stopped');
          } else {
            console.log('🎥 No camera stream to stop');
          }

          // Очищаем состояние вебкамеры
          console.log('🎥 Clearing video state...');
          set({
            isVideoEnabled: false,
            videoProducer: null,
            cameraStream: null,
            cameraAudioProducer: null,
            localCameraTrackPublishedHandler: null
          });
          
          // Обновляем отдельное состояние веб-камеры для текущего пользователя
          set((state) => {
            const newVideoStates = new Map(state.participantVideoStates);
            newVideoStates.set(state.currentUserId, false);
            const currentUserId = String(state.currentUserId);
            return {
              participantVideoStates: newVideoStates,
              participants: state.participants.map((participant) =>
                String(participant.userId) === currentUserId
                  ? { ...participant, isVideoEnabled: false, videoStream: null }
                  : participant
              ),
            };
          });

          const { currentRoomId, currentUserId } = get();
          if (currentRoomId && currentUserId) {
            get().updateVoiceChannelParticipant(currentRoomId, currentUserId, {
              isVideoEnabled: false,
              videoStream: null,
            });
          }
          
          console.log('🎥 Video state cleared');
          
          console.log('🎥 Video stopped, but audio should continue working');
          
          // 🔍 ДЕТАЛЬНАЯ ДИАГНОСТИКА АУДИО ПОСЛЕ ОСТАНОВКИ ВЕБКАМЕРЫ
          console.log('🔍🔍🔍 АУДИО ДИАГНОСТИКА ПОСЛЕ ОСТАНОВКИ ВЕБКАМЕРЫ 🔍🔍🔍');
          
          const currentState = get();
          console.log('🔍 Состояние после остановки вебкамеры:', {
            hasAudioStream: !!currentState.audioStream,
            hasLocalStream: !!currentState.localStream,
            audioStreamTracks: currentState.audioStream ? currentState.audioStream.getTracks().length : 0,
            localStreamTracks: currentState.localStream ? currentState.localStream.getTracks().length : 0,
            producersCount: currentState.producers.size,
            consumersCount: currentState.consumers.size
          });
          
          // Проверяем audio producers
          const audioProducers = Array.from(currentState.producers.values()).filter(p => p.kind === 'audio');
          console.log('🔍 Audio producers после остановки вебкамеры:', audioProducers.length);
          audioProducers.forEach(producer => {
            console.log('🔍 Audio producer:', {
              id: producer.id,
              kind: producer.kind,
              closed: producer.closed,
              paused: producer.paused,
              appData: producer.appData
            });
          });
          
          // Проверяем audio consumers
          const audioConsumers = Array.from(currentState.consumers.values()).filter(c => c.kind === 'audio');
          console.log('🔍 Audio consumers после остановки вебкамеры:', audioConsumers.length);
          audioConsumers.forEach(consumer => {
            console.log('🔍 Audio consumer:', {
              id: consumer.id,
              kind: consumer.kind,
              closed: consumer.closed,
              paused: consumer.paused,
              producerPaused: consumer.producerPaused,
              producerId: consumer.producer ? consumer.producer.id : 'NO_PRODUCER',
              producerClosed: consumer.producer ? consumer.producer.closed : 'NO_PRODUCER',
              producerPausedState: consumer.producer ? consumer.producer.paused : 'NO_PRODUCER'
            });
          });
          
          // Проверяем, что основной аудио producer не затронут
          console.log('🎥 Final state after stop:', {
            isVideoEnabled: currentState.isVideoEnabled,
            hasVideoProducer: !!currentState.videoProducer,
            hasCameraStream: !!currentState.cameraStream,
            hasAudioStream: !!currentState.audioStream,
            hasLocalStream: !!currentState.localStream,
            producersCount: currentState.producers.size,
            producersKeys: Array.from(currentState.producers.keys())
          });
          
          console.log('🎥 Remaining producers after video stop:', Array.from(currentState.producers.keys()));
          console.log('🎥 Audio context state:', currentState.audioContext?.state);
          console.log('🎥 Camera stream state:', currentState.cameraStream ? 'exists' : 'null');
          console.log('🎥 Is video enabled:', currentState.isVideoEnabled);
          
          // Проверяем, есть ли активные аудио треки в основном потоке
          if (currentState.audioStream) {
            const audioTracks = currentState.audioStream.getAudioTracks();
            console.log('🎥 Main audio stream tracks:', audioTracks.length);
            audioTracks.forEach(track => {
              console.log('🎥 Main audio track:', track.label, 'enabled:', track.enabled, 'readyState:', track.readyState);
            });
          } else {
            console.log('🎥 Main audio stream: null');
          }

          // Проверяем localStream
          if (currentState.localStream) {
            const localTracks = currentState.localStream.getTracks();
            console.log('🎥 Local stream tracks:', localTracks.length);
            localTracks.forEach(track => {
              console.log('🎥 Local track:', track.label, 'kind:', track.kind, 'enabled:', track.enabled, 'readyState:', track.readyState);
            });
          } else {
            console.log('🎥 Local stream: null');
          }

          // Проверяем состояние consumers
          const finalState = get();
          console.log('🎥 Consumers after video stop:', Array.from(finalState.consumers.keys()));
          console.log('🎥 Consumers count:', finalState.consumers.size);
          finalState.consumers.forEach((consumer, id) => {
            console.log('🎥 Consumer:', id, 'kind:', consumer.kind, 'paused:', consumer.paused, 'producerPaused:', consumer.producerPaused, 'closed:', consumer.closed);
            console.log('🎥 Consumer producer:', consumer.producerId, 'producer closed:', consumer.producer?.closed, 'producer paused:', consumer.producer?.paused);
          });

          // Проверяем состояние producers
          console.log('🎥 Producers after video stop:', Array.from(finalState.producers.keys()));
          console.log('🎥 Producers count:', finalState.producers.size);
          finalState.producers.forEach((producer, id) => {
            console.log('🎥 Producer:', id, 'kind:', producer.kind, 'paused:', producer.paused, 'closed:', producer.closed);
          });

          // Проверяем audio elements
          console.log('🎥 Audio elements count:', finalState.audioElements.size);
          finalState.audioElements.forEach((audioElement, userId) => {
            console.log('🎥 Audio element for user:', userId, 'srcObject:', !!audioElement.srcObject, 'paused:', audioElement.paused, 'muted:', audioElement.muted, 'currentTime:', audioElement.currentTime, 'duration:', audioElement.duration);
            if (audioElement.srcObject) {
              console.log('🎥 Audio element srcObject tracks:', audioElement.srcObject.getTracks().length);
              audioElement.srcObject.getTracks().forEach(track => {
                console.log('🎥 Audio track:', track.label, 'kind:', track.kind, 'enabled:', track.enabled, 'readyState:', track.readyState);
              });
            }
          });

          // Проверяем gain nodes
          console.log('🎥 Gain nodes count:', finalState.gainNodes.size);
          finalState.gainNodes.forEach((gainNode, userId) => {
            console.log('🎥 Gain node for user:', userId, 'gain:', gainNode.gain.value, 'context:', gainNode.context.state);
          });

          console.log('🎥🎥🎥 STOP VIDEO END 🎥🎥🎥');
          console.log('Video stopped successfully');
        } catch (error) {
          console.error('Error stopping video:', error);
          set({ error: 'Failed to stop video: ' + error.message });
        }
      }
    }),
    {
      name: 'call-store',
    }
  )
);

if (typeof window !== 'undefined') {
  window.addEventListener('voiceCallSettingsChanged', () => {
    void applyLiveVoiceCallSettings(useCallStore.getState());
  });
}
