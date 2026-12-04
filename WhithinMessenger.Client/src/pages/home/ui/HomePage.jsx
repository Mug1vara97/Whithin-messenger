import React, { useState, useEffect, useCallback, useRef, useMemo, memo } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { ChatList } from '../../../widgets/chat-list';
import { ServerList } from '../../../widgets/server-list';
import {
  DiscoverySidebar,
  DiscoveryMainPanel,
  DISCOVERY_TAB,
} from '../../../widgets/discovery-hub';
import { OPEN_DISCOVERY_EVENT } from '../../../shared/lib/utils/discoveryEvents';
import {
  getDiscoveryPath,
  isDiscoveryPath,
  parseDiscoveryTab,
} from '../../../widgets/discovery-hub/ui/discoveryRoutes';
import { ChatRoom } from '../../../widgets/chat-room';
import { ServerPanel } from '../../../widgets/server-panel';
import { FriendsPanel } from '../../../widgets/friends-panel';
import { FeedPanel } from '../../../widgets/feed-panel';
import { VoiceCallView } from '../../../widgets/voice-call';
import { ServerSettingsPage } from '../../server-settings/ui';
import IdeasBoardView from '../../../widgets/ideas-board/ui/IdeasBoardView';
import NewsChannelView from '../../../widgets/news-channel/ui/NewsChannelView';
import { isVoiceChannel, isIdeasBoardChannel, isNewsChannel } from '../../../shared/lib/constants/chatChannelTypes';
import { useServer } from '../../../entities/server/hooks';
import { serverApi } from '../../../entities/server/api/serverApi';
import { useChatList } from '../../../entities/chat';
import { useNotificationContext } from '../../../shared/lib/contexts/NotificationContext';
import { useAuthContext } from '../../../shared/lib/contexts/AuthContext';
import { useServerContext } from '../../../shared/lib/contexts/useServerContext';
import { useConnectionContext } from '../../../shared/lib/contexts/ConnectionContext';
import { useProfileModal } from '../../../shared/lib/contexts/ProfileModalContext';
import { NotificationsModal, CreateServerModal } from '../../../shared/ui/organisms';
import { soundpadBridge } from '../../../shared/lib/soundpad/soundpadBridge';
import { UserAvatar, UserPanel } from '../../../shared/ui';
import { ResizableSidebarShell } from '../../../shared/ui/molecules/ResizableSidebarShell';
import { Call, CallEnd } from '@mui/icons-material';
import { BASE_URL } from '../../../shared/lib/constants/apiEndpoints';
import { findChannelInCategories } from '../../../shared/lib/voice/callOnlyVoiceChannels';
import { getAppSoundUrl } from '../../../shared/lib/utils/appSoundSettings';
import { NOTIFICATIONS_TOGGLE_PANEL_EVENT, notifyNotificationsPanelState } from '../../../shared/lib/utils/notificationPanelEvents';
import { CALL_RING_TIMEOUT_MS } from '../../../shared/lib/utils/callLogHelpers';
import { isElectronDesktop } from '../../../shared/lib/utils/desktopCallOverlayBridge';
import {
  canMuteMembers,
  canManageMessages,
  canSendMessages,
  getServerPermissions,
  isServerOwner as checkIsServerOwner,
} from '../../../entities/role/lib/serverPermissions';
import { voiceCallApi } from '../../../entities/voice-call/api/voiceCallApi';
import { useCallStore } from '../../../shared/lib/stores/callStore';
// import { VoiceChannelSelector } from '../../../shared/ui/molecules';
import './HomePage.css';

const HomePage = () => {
  const { serverId, channelId, chatId, eventId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuthContext();
  const { openSettings, closeSettings, isSettingsOpen } = useProfileModal();
  const connectionContext = useConnectionContext();
  const getConnection = connectionContext?.getConnection;
  const acquireGroup = connectionContext?.acquireGroup;
  
  const [selectedChat, setSelectedChat] = useState(null);
  const [selectedServer, setSelectedServer] = useState(null);
  const [serverDataFromPanel, setServerDataFromPanel] = useState(null);
  const [pendingOpenEventId, setPendingOpenEventId] = useState(eventId || null);
  const [discoverySearch, setDiscoverySearch] = useState('');
  const [showCreateServerModal, setShowCreateServerModal] = useState(false);
  const [showNotificationsModal, setShowNotificationsModal] = useState(false);
  const [markingAllNotificationsAsRead, setMarkingAllNotificationsAsRead] = useState(false);
  
  const showFriends = location.pathname === '/channels/@me/friends';
  const showFeed =
    location.pathname === '/channels/@me/feed' ||
    location.pathname.startsWith('/channels/@me/feed/') ||
    location.pathname === '/channels/@me';
  const showDiscovery = isDiscoveryPath(location.pathname);
  const showServerSettings = /^\/server\/[^/]+\/settings\/?$/.test(location.pathname);
  const discoveryTab = parseDiscoveryTab(location.pathname) ?? DISCOVERY_TAB.SERVERS;

  useEffect(() => {
    if (eventId) {
      setPendingOpenEventId(eventId);
    }
  }, [eventId]);

  useEffect(() => {
    if (!showDiscovery) return;
    setSelectedServer(null);
    setSelectedChat(null);
  }, [showDiscovery]);

  useEffect(() => {
    if (!isDiscoveryPath(location.pathname)) return;
    const section = location.pathname.replace(/^\/discovery\/?/, '');
    if (section && !Object.values(DISCOVERY_TAB).includes(section)) {
      navigate(getDiscoveryPath(DISCOVERY_TAB.SERVERS), { replace: true });
    }
  }, [location.pathname, navigate]);

  const { server: serverData, isLoading: serverLoading, accessDenied: serverAccessDenied } = useServer(serverId);
  // const [createdServerData, setCreatedServerData] = useState(null); // Не используется
  const handleChatCreatedNavigate = useCallback((createdChatId) => {
    navigate(`/channels/@me/${createdChatId}`);
  }, [navigate]);

  const { chats, createPrivateChat, unreadCountByChat: messageUnreadCountByChat, initialChatsLoaded, refreshChats, searchResults, isSearching, isLoading, searchUsers, pinChat, unpinChat, reorderPinnedChats } = useChatList(user?.id || null, handleChatCreatedNavigate);
  const savedMessagesChatId = useMemo(
    () => chats.find((chat) => chat.isSavedMessages)?.chatId ?? null,
    [chats],
  );
  const { createServer, fetchServers, servers, serversListReady, createConnection } = useServerContext();
  const {
    notifications,
    unreadCount,
    unreadCountByChat: notificationUnreadCountByChat,
    unreadCountByServer,
    loading: notificationsLoading,
    error: notificationsError,
    markAsRead,
    markChatAsRead,
    markAllAsRead,
    deleteNotification,
    refreshNotifications,
    refreshUnreadCount
  } = useNotificationContext();
  const markReadTimerRef = useRef(null);

  // Состояние для активного звонка в чате
  const [activeChatCall, setActiveChatCall] = useState(null);
  const [incomingCall, setIncomingCall] = useState(null);
  const [groupChatConnection, setGroupChatConnection] = useState(null);
  const activeChatCallRef = useRef(null);
  const incomingCallRef = useRef(null);
  const groupChatConnectionRef = useRef(null);
  const localCallAcceptChatIdRef = useRef(null);
  const ringtoneAudioRef = useRef(null);
  const outgoingRingtoneAudioRef = useRef(null);
  /** chatId -> release() из ConnectionContext.acquireGroup */
  const joinedChatGroupsRef = useRef(new Map());
  const chatsRef = useRef([]);
  const callerProfilesRef = useRef(new Map());
  const waitingForRingtoneGestureRef = useRef(false);
  const gestureRetryHandlerRef = useRef(null);
  /** Синхронизация URL /channels/@me/:chatId со списком чатов (избегаем редиректа на / пока чаты не загрузились). */
  const privateChatRouteResolveRef = useRef({ chatId: null, refreshCalls: 0 });

  // Функция для обработки звонков в чатах
  const handleJoinVoiceChannel = useCallback((callData) => {
    console.log('HomePage: handleJoinVoiceChannel called with:', callData);

    const withRinging = Boolean(callData.withRinging);
    const call = {
      chatId: callData.chatId,
      chatName: callData.roomName,
      userId: callData.userId,
      userName: callData.userName,
      withRinging,
      isAnswered: !withRinging,
      callAnsweredAt: withRinging ? null : Date.now(),
    };
    activeChatCallRef.current = call;
    setActiveChatCall(call);
    
    console.log('HomePage: Voice call started in chat:', callData.roomName);
  }, []);

  const stopOutgoingCallRingtone = useCallback(() => {
    if (!outgoingRingtoneAudioRef.current) return;
    outgoingRingtoneAudioRef.current.pause();
    outgoingRingtoneAudioRef.current.currentTime = 0;
    outgoingRingtoneAudioRef.current = null;
  }, []);

  const markOutgoingCallAnswered = useCallback((chatId) => {
    const call = activeChatCallRef.current;
    if (!call || String(call.chatId) !== String(chatId) || call.isAnswered) return;
    const answered = { ...call, isAnswered: true, callAnsweredAt: Date.now() };
    activeChatCallRef.current = answered;
    setActiveChatCall(answered);
    stopOutgoingCallRingtone();
  }, [stopOutgoingCallRingtone]);

  const forceEndOutgoingRingingCall = useCallback(async (chatId, reportMissed = false) => {
    const call = activeChatCallRef.current;
    const voice = useCallStore.getState();
    if (!chatId || String(call?.chatId) !== String(chatId) || !call.withRinging ||
        call.isAnswered || String(voice.currentRoomId) !== String(chatId)) return;
    if (String(voiceCallApi.roomId) === String(chatId) && voiceCallApi.room?.remoteParticipants.size) {
      markOutgoingCallAnswered(chatId);
      return;
    }

    stopOutgoingCallRingtone();
    activeChatCallRef.current = null;
    setActiveChatCall(null);
    if (reportMissed) {
      groupChatConnectionRef.current?.invoke('ReportMissedCall', chatId).catch((error) => {
        console.warn('HomePage: outgoing ReportMissedCall failed:', error);
      });
    }
    try {
      await voice.endCall();
    } catch (error) {
      console.warn('HomePage: forceEndOutgoingRingingCall failed:', error);
    }
  }, [markOutgoingCallAnswered, stopOutgoingCallRingtone]);

  const handleEndChatCall = useCallback(async () => {
    console.log('HomePage: Ending chat call');
    const call = activeChatCallRef.current;
    const connection = groupChatConnectionRef.current;

    stopOutgoingCallRingtone();

    if (call && connection?.state === 'Connected') {
      try {
        if (call.isAnswered && call.callAnsweredAt) {
          const duration = Math.max(1, Math.floor((Date.now() - call.callAnsweredAt) / 1000));
          await connection.invoke('EndCall', call.chatId, duration);
        } else if (call.withRinging) {
          await connection.invoke('CancelOutgoingCall', call.chatId);
        }
      } catch (error) {
        console.warn('HomePage: call hangup signaling failed:', error);
      }
    }

    try {
      await useCallStore.getState().endCall();
    } catch (error) {
      console.warn('HomePage: endCall failed:', error);
    }

    setActiveChatCall(null);
  }, [stopOutgoingCallRingtone]);

  const stopIncomingCallRingtone = useCallback(() => {
    if (gestureRetryHandlerRef.current) {
      const handler = gestureRetryHandlerRef.current;
      window.removeEventListener('pointerdown', handler);
      window.removeEventListener('keydown', handler);
      window.removeEventListener('touchstart', handler);
      gestureRetryHandlerRef.current = null;
    }
    waitingForRingtoneGestureRef.current = false;

    if (!ringtoneAudioRef.current) return;

    ringtoneAudioRef.current.pause();
    ringtoneAudioRef.current.currentTime = 0;
    ringtoneAudioRef.current = null;
  }, []);

  const tryPlayIncomingRingtone = useCallback((audio) => {
    if (!audio) return;

    audio.play().then(() => {
      waitingForRingtoneGestureRef.current = false;
      if (gestureRetryHandlerRef.current) {
        const handler = gestureRetryHandlerRef.current;
        window.removeEventListener('pointerdown', handler);
        window.removeEventListener('keydown', handler);
        window.removeEventListener('touchstart', handler);
        gestureRetryHandlerRef.current = null;
      }
    }).catch((error) => {
      if (error?.name === 'NotAllowedError') {
        if (waitingForRingtoneGestureRef.current) return;
        waitingForRingtoneGestureRef.current = true;

        const retryPlayback = () => {
          const currentAudio = ringtoneAudioRef.current;
          if (!currentAudio) return;
          currentAudio.play().catch(() => {
            // Если браузер все еще блокирует, ждем следующий жест пользователя.
          });
        };

        gestureRetryHandlerRef.current = retryPlayback;
        window.addEventListener('pointerdown', retryPlayback, { passive: true });
        window.addEventListener('keydown', retryPlayback);
        window.addEventListener('touchstart', retryPlayback, { passive: true });
        return;
      }

      console.warn('HomePage: failed to play incoming call ringtone:', error);
    });
  }, []);

  useEffect(() => {
    chatsRef.current = Array.isArray(chats) ? chats : [];
  }, [chats]);

  useEffect(() => {
    activeChatCallRef.current = activeChatCall;
  }, [activeChatCall]);

  useEffect(() => {
    incomingCallRef.current = incomingCall;
  }, [incomingCall]);

  useEffect(() => {
    groupChatConnectionRef.current = groupChatConnection;
  }, [groupChatConnection]);

  useEffect(() => {
    soundpadBridge.warmUpInAppMixer().catch(() => {});
  }, []);

  useEffect(() => {
    const onToggleNotificationsPanel = () => setShowNotificationsModal((prev) => !prev);
    window.addEventListener(NOTIFICATIONS_TOGGLE_PANEL_EVENT, onToggleNotificationsPanel);
    return () => window.removeEventListener(NOTIFICATIONS_TOGGLE_PANEL_EVENT, onToggleNotificationsPanel);
  }, []);

  useEffect(() => {
    notifyNotificationsPanelState(showNotificationsModal);
  }, [showNotificationsModal]);

  useEffect(() => {
    if (!user?.id || !getConnection) return undefined;

    let mounted = true;
    let incomingCallHandler = null;
    let messageSentHandler = null;
    let callMissedHandler = null;
    let callAcceptedHandler = null;
    let callCancelledHandler = null;
    let incomingCallDismissedHandler = null;

    const setupIncomingCallListener = async () => {
      try {
        const connection = await getConnection('groupchathub', user.id);
        if (!mounted) return;

        setGroupChatConnection(connection);

        incomingCallHandler = (payload) => {
          const chatIdValue = payload?.chatId || payload?.ChatId;
          const callerId = payload?.callerId || payload?.CallerId;
          const callerName = payload?.caller || payload?.Caller;

          if (!chatIdValue) return;
          if (String(callerId) === String(user.id)) return;

          const matchedChat = chatsRef.current.find((chat) => String(chat.chatId || chat.chat_id) === String(chatIdValue));
          const displayName = matchedChat?.groupName || matchedChat?.username || callerName || 'Неизвестный';
          const callerKey = callerId ? String(callerId) : '';
          const cachedCallerProfile = callerKey ? callerProfilesRef.current.get(callerKey) : null;

          const fallbackAvatarUrl = matchedChat?.avatarUrl || matchedChat?.avatar || null;
          const fallbackAvatarColor = matchedChat?.avatarColor || '#5865F2';

          setIncomingCall({
            chatId: String(chatIdValue),
            callerId: callerKey || null,
            callerName: callerName || displayName,
            chatName: displayName,
            avatarUrl: cachedCallerProfile?.avatarUrl || fallbackAvatarUrl,
            avatarColor: cachedCallerProfile?.avatarColor || fallbackAvatarColor
          });

          if (callerKey && !cachedCallerProfile) {
            fetch(`${BASE_URL}/api/profile/${callerKey}/profile`)
              .then(async (response) => {
                if (!response.ok) return null;
                const profile = await response.json();
                return {
                  avatarUrl: profile?.avatar || null,
                  avatarColor: profile?.avatarColor || fallbackAvatarColor
                };
              })
              .then((profileData) => {
                if (!profileData) return;

                callerProfilesRef.current.set(callerKey, profileData);
                setIncomingCall((prev) => {
                  if (!prev || prev.callerId !== callerKey) return prev;
                  return {
                    ...prev,
                    avatarUrl: profileData.avatarUrl || prev.avatarUrl,
                    avatarColor: profileData.avatarColor || prev.avatarColor
                  };
                });
              })
              .catch((error) => {
                console.warn('HomePage: failed to load caller avatar for incoming call:', error);
              });
          }
        };

        messageSentHandler = (payload) => {
          const messageId = payload?.messageId ?? payload?.MessageId;
          const chatIdValue = payload?.chatId ?? payload?.ChatId;
          const senderId = payload?.senderId ?? payload?.SenderId;
          if (!messageId || !chatIdValue) return;
          if (String(senderId) === String(user.id)) return;

          const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
          if (!uuidPattern.test(String(messageId))) return;

          connection
            .invoke('AcknowledgeDelivery', String(messageId), String(chatIdValue))
            .catch((error) => {
              console.warn('HomePage: AcknowledgeDelivery failed:', error);
            });
        };

        callMissedHandler = (payload) => {
          const callerId = payload?.callerId ?? payload?.CallerId;
          const chatIdValue = payload?.chatId ?? payload?.ChatId;
          if (String(callerId) === String(user.id)) {
            forceEndOutgoingRingingCall(chatIdValue);
          }
          if (chatIdValue && incomingCallRef.current?.chatId === String(chatIdValue)) {
            setIncomingCall(null);
          }
        };

        callCancelledHandler = (payload) => {
          const callerId = payload?.callerId ?? payload?.CallerId;
          const chatIdValue = payload?.chatId ?? payload?.ChatId;
          if (String(callerId) === String(user.id)) {
            forceEndOutgoingRingingCall(chatIdValue);
          }
          if (chatIdValue && incomingCallRef.current?.chatId === String(chatIdValue)) {
            setIncomingCall(null);
          }
        };

        callAcceptedHandler = (payload) => {
          const chatIdValue = payload?.chatId ?? payload?.ChatId;
          const calleeId = payload?.calleeId ?? payload?.CalleeId;
          if (!chatIdValue) return;

          const chatIdStr = String(chatIdValue);
          markOutgoingCallAnswered(chatIdStr);

          if (!calleeId || String(calleeId) !== String(user.id)) return;

          const isLocalAccept = localCallAcceptChatIdRef.current === chatIdStr;
          localCallAcceptChatIdRef.current = null;
          const pendingIncoming =
            incomingCallRef.current?.chatId === chatIdStr ? incomingCallRef.current : null;
          const alreadyInCall = activeChatCallRef.current?.chatId === chatIdStr;

          if (pendingIncoming) {
            setIncomingCall(null);
          }

          if (!alreadyInCall && !isLocalAccept && pendingIncoming) {
            // Answered on another device — only stop ringing here, do not auto-join.
            return;
          }
        };

        incomingCallDismissedHandler = (payload) => {
          const chatIdValue = payload?.chatId ?? payload?.ChatId;
          if (!chatIdValue) return;

          const chatIdStr = String(chatIdValue);
          if (incomingCallRef.current?.chatId === chatIdStr) {
            setIncomingCall(null);
          }
        };

        connection.on('IncomingCall', incomingCallHandler);
        connection.on('MessageSent', messageSentHandler);
        connection.on('CallMissed', callMissedHandler);
        connection.on('CallCancelled', callCancelledHandler);
        connection.on('CallAccepted', callAcceptedHandler);
        connection.on('IncomingCallDismissed', incomingCallDismissedHandler);
        groupChatConnectionRef.current = connection;
      } catch (error) {
        console.error('HomePage: failed to setup IncomingCall listener', error);
      }
    };

    setupIncomingCallListener();

    return () => {
      mounted = false;
      if (groupChatConnectionRef.current) {
        if (incomingCallHandler) {
          groupChatConnectionRef.current.off('IncomingCall', incomingCallHandler);
        }
        if (messageSentHandler) {
          groupChatConnectionRef.current.off('MessageSent', messageSentHandler);
        }
        if (callMissedHandler) {
          groupChatConnectionRef.current.off('CallMissed', callMissedHandler);
        }
        if (callCancelledHandler) {
          groupChatConnectionRef.current.off('CallCancelled', callCancelledHandler);
        }
        if (callAcceptedHandler) {
          groupChatConnectionRef.current.off('CallAccepted', callAcceptedHandler);
        }
        if (incomingCallDismissedHandler) {
          groupChatConnectionRef.current.off('IncomingCallDismissed', incomingCallDismissedHandler);
        }
      }
    };
  }, [getConnection, user?.id, user?.username, navigate, handleJoinVoiceChannel, forceEndOutgoingRingingCall, markOutgoingCallAnswered]);

  useEffect(() => {
    if (!groupChatConnection || groupChatConnection.state !== 'Connected' || !Array.isArray(chats) || !acquireGroup) return;

    // Соединение общее с useChat: членство в группах — через ref-count в ConnectionContext,
    // переподписка после реконнекта там же.
    const wantedChatIds = new Set();
    chats.forEach((chat) => {
      const chatIdValue = String(chat.chatId || chat.chat_id || '');
      if (!chatIdValue) return;
      wantedChatIds.add(chatIdValue);
      if (joinedChatGroupsRef.current.has(chatIdValue)) return;
      joinedChatGroupsRef.current.set(chatIdValue, acquireGroup('chat', chatIdValue));
    });

    // Чаты, которых больше нет в списке (удалены/покинуты), отпускаем.
    for (const [chatIdValue, release] of Array.from(joinedChatGroupsRef.current.entries())) {
      if (!wantedChatIds.has(chatIdValue)) {
        joinedChatGroupsRef.current.delete(chatIdValue);
        release();
      }
    }

    groupChatConnection
      .invoke('AcknowledgePendingDeliveries')
      .catch((error) => {
        console.warn('HomePage: AcknowledgePendingDeliveries failed:', error);
      });
  }, [chats, groupChatConnection, acquireGroup]);

  useEffect(() => () => {
    for (const release of joinedChatGroupsRef.current.values()) {
      release();
    }
    joinedChatGroupsRef.current.clear();
  }, []);

  const activeIncomingCallKey = incomingCall
    ? `${incomingCall.chatId}:${incomingCall.callerId || incomingCall.callerName || ''}`
    : null;

  useEffect(() => {
    if (!activeIncomingCallKey) {
      stopIncomingCallRingtone();
      return undefined;
    }

    const audio = new Audio(getAppSoundUrl('incomingCall') || '/den-den-mushi.mp3');
    audio.loop = true;
    audio.volume = 0.45;
    ringtoneAudioRef.current = audio;

    tryPlayIncomingRingtone(audio);

    return () => {
      stopIncomingCallRingtone();
    };
  }, [activeIncomingCallKey, stopIncomingCallRingtone, tryPlayIncomingRingtone]);

  useEffect(() => {
    if (!incomingCall) return undefined;

    const timeoutId = setTimeout(() => {
      const current = incomingCallRef.current;
      if (!current?.chatId) return;
      groupChatConnectionRef.current
        ?.invoke('ReportMissedCall', current.chatId)
        .catch((error) => {
          console.warn('HomePage: ReportMissedCall failed:', error);
        });
      setIncomingCall(null);
    }, CALL_RING_TIMEOUT_MS);

    return () => clearTimeout(timeoutId);
  }, [incomingCall]);

  useEffect(() => {
    const shouldPlayOutgoingRing =
      Boolean(activeChatCall?.withRinging) && !activeChatCall?.isAnswered;

    if (!shouldPlayOutgoingRing) {
      stopOutgoingCallRingtone();
      return undefined;
    }

    const audio = new Audio(getAppSoundUrl('incomingCall') || '/den-den-mushi.mp3');
    audio.loop = true;
    audio.volume = 0.4;
    outgoingRingtoneAudioRef.current = audio;
    audio.play().catch((error) => {
      console.warn('HomePage: failed to play outgoing call ringtone:', error);
    });

    const chatId = activeChatCall.chatId;
    const detectAnswer = (voice) => {
      if (String(voice.currentRoomId) === String(chatId) &&
          String(voiceCallApi.roomId) === String(chatId) && voiceCallApi.room?.remoteParticipants.size) {
        markOutgoingCallAnswered(chatId);
      }
    };
    const unsubscribe = useCallStore.subscribe(detectAnswer);
    detectAnswer(useCallStore.getState());
    const outgoingTimeoutId = setTimeout(() => {
      forceEndOutgoingRingingCall(chatId, true);
    }, CALL_RING_TIMEOUT_MS);

    return () => {
      unsubscribe();
      clearTimeout(outgoingTimeoutId);
      stopOutgoingCallRingtone();
    };
  }, [
    activeChatCall?.withRinging,
    activeChatCall?.isAnswered,
    activeChatCall?.chatId,
    forceEndOutgoingRingingCall,
    markOutgoingCallAnswered,
    stopOutgoingCallRingtone,
  ]);

  useEffect(() => {
    if (activeChatCall) {
      setIncomingCall(null);
    }
  }, [activeChatCall]);

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('incomingCallChanged', { detail: incomingCall }));
  }, [incomingCall]);

  const handleAcceptIncomingCall = useCallback(() => {
    const current = incomingCallRef.current;
    if (!current || !user?.id) return;

    localCallAcceptChatIdRef.current = current.chatId;

    groupChatConnectionRef.current
      ?.invoke('AcceptCall', current.chatId)
      .catch((error) => {
        console.warn('HomePage: AcceptCall failed:', error);
      });

    const callData = {
      roomId: current.chatId,
      roomName: `Звонок с ${current.chatName}`,
      userName: user.username,
      userId: user.id,
      isPrivateCall: true,
      chatId: current.chatId,
    };

    handleJoinVoiceChannel(callData);
    navigate(`/channels/@me/${current.chatId}`);
    setIncomingCall(null);
  }, [handleJoinVoiceChannel, navigate, user?.id, user?.username]);

  const handleDeclineIncomingCall = useCallback(() => {
    const current = incomingCallRef.current;
    if (current?.chatId) {
      groupChatConnectionRef.current
        ?.invoke('DeclineCall', current.chatId)
        .catch((error) => {
          console.warn('HomePage: DeclineCall failed:', error);
        });
    }
    setIncomingCall(null);
  }, []);

  useEffect(() => {
    const onOverlayAction = (event) => {
      if (event.detail?.action === 'accept') {
        handleAcceptIncomingCall();
      } else if (event.detail?.action === 'decline') {
        handleDeclineIncomingCall();
      }
    };

    window.addEventListener('incomingCallOverlayAction', onOverlayAction);
    return () => window.removeEventListener('incomingCallOverlayAction', onOverlayAction);
  }, [handleAcceptIncomingCall, handleDeclineIncomingCall]);

  React.useEffect(() => {
    if (user?.id) {
      console.log('HomePage: Creating server connection for user:', user.id);
      createConnection(user.id);
    }
  }, [user?.id, createConnection]); // Возвращаем createConnection

  React.useEffect(() => {
    const handleServerCreated = (event) => {
      const serverData = event.detail;
      console.log('HomePage: ServerCreated event received, navigating to new server:', serverData);
      console.log('HomePage: Current location:', window.location.pathname);
      console.log('HomePage: Target URL:', `/server/${serverData.serverId}`);
      
      setTimeout(() => {
        console.log('HomePage: Executing navigation to:', `/server/${serverData.serverId}`);
        try {
          navigate(`/server/${serverData.serverId}`);
          console.log('HomePage: Navigation executed successfully');
        } catch (error) {
          console.error('HomePage: Navigation failed:', error);
        }
      }, 200);
    };

    window.addEventListener('serverCreated', handleServerCreated);
    
    return () => {
      window.removeEventListener('serverCreated', handleServerCreated);
    };
  }, [navigate]);

  useEffect(() => {
    if (serverAccessDenied) {
      console.warn('SECURITY WARNING: Server API returned access denied. Redirecting to home page.');
      setSelectedServer(null);
      setSelectedChat(null);
      navigate('/', { replace: true });
    }
  }, [serverAccessDenied, navigate]);

  useEffect(() => {
    if (servers && servers.length > 0) {
      console.log('HomePage: Servers updated:', servers);
    }
  }, [servers]);

  useEffect(() => {
    if (serverId && serverData) {
      console.log('HomePage: Setting selectedServer to:', serverData);
      setSelectedServer(serverData);
    }
  }, [serverId, serverData]);

  useEffect(() => {
    if (!serversListReady || !selectedServer || !serverId) {
      return undefined;
    }
    if (String(selectedServer.serverId) !== String(serverId)) {
      return undefined;
    }

    const isServerInList = servers.some(
      (server) => String(server.serverId) === String(selectedServer.serverId),
    );
    if (isServerInList) {
      return undefined;
    }

    const timeoutId = window.setTimeout(() => {
      setSelectedServer(null);
      setSelectedChat(null);
      navigate('/channels/@me');
    }, 1000);

    return () => window.clearTimeout(timeoutId);
  }, [selectedServer, servers, serverId, navigate, serversListReady]);

  useEffect(() => {
    if (serverId && channelId && !serverLoading) {
      const timeoutId = setTimeout(() => {
        const currentServerData = serverDataFromPanel || serverData;
        if (!currentServerData?.categories) {
          return;
        }
        console.log('HomePage: Using serverDataFromPanel:', !!serverDataFromPanel);
        console.log('HomePage: Using serverData:', !!serverData);
        console.log('HomePage: Current server data source:', serverDataFromPanel ? 'serverDataFromPanel' : 'serverData');
        
        if (currentServerData) {
          const foundChannel = currentServerData.categories
            ?.flatMap(category => category.chats || category.Chats || [])
            .find(chat => String(chat.chatId || chat.ChatId || chat.chat_id) === String(channelId));
          
          const allChannels = currentServerData.categories?.flatMap(category => category.chats || category.Chats || []);
          console.log('All channels in server:', allChannels);
          console.log('All channels details:', allChannels?.map(ch => ({ 
            chatId: ch.chatId, 
            ChatId: ch.ChatId, 
            chat_id: ch.chat_id, 
            name: ch.name || ch.Name 
          })));
          console.log('HomePage: Looking for channelId:', channelId);
          console.log('HomePage: Found channel:', foundChannel);
          
          if (foundChannel) {
            const channelData = {
              ...foundChannel,
              chatId: foundChannel.chatId || foundChannel.ChatId || foundChannel.chat_id,
              groupName: foundChannel.name || foundChannel.Name || foundChannel.groupName,
              username: foundChannel.name || foundChannel.Name || foundChannel.username
            };
            console.log('HomePage: Setting selectedChat to:', channelData);
            setSelectedChat((prev) => {
              const prevId = prev?.chatId || prev?.ChatId || prev?.chat_id;
              if (prevId != null && String(prevId) === String(channelData.chatId)) {
                return prev;
              }
              return channelData;
            });
          } else {
            console.log('HomePage: Channel not found, setting selectedChat to null');
            setSelectedChat(null);
            navigate(`/server/${serverId}`, { replace: true });
          }
        }
      }, 200);
      
      return () => clearTimeout(timeoutId);
    }
    return undefined;
  }, [serverId, channelId, serverData, serverDataFromPanel, serverLoading, navigate]);

  // Слушаем событие переключения канала для обновления интерфейса
  useEffect(() => {
    const handleVoiceChannelSwitched = (event) => {
      const { channelId: newChannelId, channelName: newChannelName, sourceChannelId } = event.detail;
      console.log('HomePage: voiceChannelSwitched event received:', { newChannelId, newChannelName, sourceChannelId, currentSelectedChat: selectedChat });
      
      // Если переключились в канал, который сейчас открыт, обновляем selectedChat
      if (selectedChat && (selectedChat.chatId || selectedChat.chat_id) === newChannelId) {
        console.log('HomePage: Updating selectedChat with new channel name:', newChannelName);
        setSelectedChat(prev => ({
          ...prev,
          groupName: newChannelName,
          name: newChannelName,
          Name: newChannelName,
          username: newChannelName
        }));
      } else if (selectedChat && (selectedChat.chatId || selectedChat.chat_id) === sourceChannelId) {
        // Если переключились из канала, который сейчас открыт, обновляем selectedChat на новый канал
        console.log('HomePage: User switched from current channel, updating selectedChat to new channel:', newChannelId);
        
        // Получаем данные нового канала из serverData
        const currentServerData = serverDataFromPanel || serverData;
        if (currentServerData) {
          const allChannels = currentServerData.categories?.flatMap(category => category.chats || category.Chats || []) || [];
          const foundChannel = allChannels.find(chat => 
            (chat.chatId || chat.ChatId || chat.chat_id) === newChannelId
          );
          
          if (foundChannel) {
            const channelData = {
              ...foundChannel,
              chatId: foundChannel.chatId || foundChannel.ChatId || foundChannel.chat_id,
              groupName: foundChannel.name || foundChannel.Name || foundChannel.groupName || newChannelName,
              name: foundChannel.name || foundChannel.Name || newChannelName,
              Name: foundChannel.name || foundChannel.Name || newChannelName,
              username: foundChannel.name || foundChannel.Name || foundChannel.username || newChannelName,
              chatType: foundChannel.typeId || foundChannel.chatType,
              chatTypeId: foundChannel.typeId || foundChannel.chatType,
              isGroupChat: false,
              isServerChat: true
            };
            console.log('HomePage: Setting selectedChat to new channel:', channelData);
            setSelectedChat(channelData);
            
            // Обновляем URL без перезагрузки страницы (используем replace: true для сохранения состояния)
            if (serverId) {
              // Используем window.history для обновления URL без размонтирования компонентов
              window.history.replaceState(null, '', `/server/${serverId}/${newChannelId}`);
            }
          } else {
            // Если канал не найден в данных сервера, создаем базовый объект
            console.log('HomePage: Channel not found in server data, creating basic channel object');
            setSelectedChat({
              chatId: newChannelId,
              chat_id: newChannelId,
              groupName: newChannelName,
              name: newChannelName,
              Name: newChannelName,
              username: newChannelName,
              chatType: '44444444-4444-4444-4444-444444444444',
              chatTypeId: '44444444-4444-4444-4444-444444444444',
              isGroupChat: false,
              isServerChat: true
            });
            
            if (serverId) {
              // Используем window.history для обновления URL без размонтирования компонентов
              window.history.replaceState(null, '', `/server/${serverId}/${newChannelId}`);
            }
          }
        } else {
          // Если нет данных сервера, создаем базовый объект
          console.log('HomePage: No server data available, creating basic channel object');
          setSelectedChat({
            chatId: newChannelId,
            chat_id: newChannelId,
            groupName: newChannelName,
            name: newChannelName,
            Name: newChannelName,
            username: newChannelName,
            chatType: '44444444-4444-4444-4444-444444444444',
            chatTypeId: '44444444-4444-4444-4444-444444444444',
            isGroupChat: false,
            isServerChat: true
          });
          
          if (serverId) {
            // Используем window.history для обновления URL без размонтирования компонентов
            window.history.replaceState(null, '', `/server/${serverId}/${newChannelId}`);
          }
        }
      }
    };
    
    window.addEventListener('voiceChannelSwitched', handleVoiceChannelSwitched);
    return () => {
      window.removeEventListener('voiceChannelSwitched', handleVoiceChannelSwitched);
    };
  }, [selectedChat, serverData, serverDataFromPanel, serverId, navigate]);

  useEffect(() => {
    if (!chatId) {
      privateChatRouteResolveRef.current = { chatId: null, refreshCalls: 0 };
      return;
    }
    if (!initialChatsLoaded) {
      return;
    }

    const id = String(chatId);
    if (privateChatRouteResolveRef.current.chatId !== id) {
      privateChatRouteResolveRef.current = { chatId: id, refreshCalls: 0 };
    }

    const foundChat = chats.find((c) => String(c.chatId || c.chat_id) === id);

    if (foundChat) {
      privateChatRouteResolveRef.current.refreshCalls = 0;
      setSelectedChat((prev) => {
        const prevId = String(prev?.chatId || prev?.chat_id || '');
        const nextId = String(foundChat.chatId || foundChat.chat_id || '');
        if (prevId === nextId) {
          return { ...prev, ...foundChat };
        }
        return foundChat;
      });
      setSelectedServer(null);
      return;
    }

    if (privateChatRouteResolveRef.current.refreshCalls < 2) {
      privateChatRouteResolveRef.current.refreshCalls += 1;
      void refreshChats();
      return;
    }

    privateChatRouteResolveRef.current = { chatId: null, refreshCalls: 0 };
    setSelectedChat(null);
    setSelectedServer(null);
    navigate('/channels/@me', { replace: true });
  }, [chatId, chats, navigate, initialChatsLoaded, refreshChats]);

  const handleChatSelected = (chat) => {
    if (chat && !chat.isServerChat) {
      setSelectedChat(chat);
      setSelectedServer(null);
      navigate(`/channels/@me/${chat.chatId || chat.chat_id}`);
    } else if (chat && selectedServer) {
      setSelectedChat(chat);
      navigate(`/server/${selectedServer.serverId}/channel/${chat.chatId || chat.chat_id}`);
    } else {
      setSelectedChat(chat);
    }
  };

  const handleCloseSelectedChat = useCallback(() => {
    setSelectedChat(null);
    if (selectedServer?.serverId) {
      navigate(`/server/${selectedServer.serverId}`);
    } else {
      navigate('/channels/@me');
    }
  }, [selectedServer, navigate]);

  useEffect(() => {
    const handleVoiceCallEnded = (event) => {
      const endedChannelId = event.detail?.channelId;
      if (!endedChannelId || !selectedChat) return;

      const activeChatId = selectedChat.chatId || selectedChat.chat_id;
      if (!activeChatId || String(activeChatId) !== String(endedChannelId)) return;

      // Обычный текстовый/DM-чат со встроенным звонком — остаёмся в чате, только скрываем панель звонка.
      if (!isVoiceChannel(selectedChat)) {
        handleEndChatCall();
        return;
      }

      const currentServerData = serverDataFromPanel || serverData;
      const channelInServer = findChannelInCategories(
        currentServerData?.categories,
        endedChannelId
      );
      if (!channelInServer) {
        handleCloseSelectedChat();
      }
    };

    window.addEventListener('voiceCallEnded', handleVoiceCallEnded);
    return () => window.removeEventListener('voiceCallEnded', handleVoiceCallEnded);
  }, [selectedChat, serverData, serverDataFromPanel, handleCloseSelectedChat, handleEndChatCall]);

  const handleServerDataUpdated = useCallback((updatedServerData) => {
    console.log('HomePage: Server data updated from ServerPanel:', updatedServerData);
    console.log('HomePage: Updated categories:', updatedServerData.categories);
    console.log('HomePage: All channels in updated data:', updatedServerData.categories?.flatMap(category => category.chats || category.Chats || []));
    setServerDataFromPanel(updatedServerData);
  }, []);

  const handleServerSelected = useCallback((server) => {
    setSelectedServer(server);
    setSelectedChat(null);
    
    if (server) {
      navigate(`/server/${server.serverId}`);
    } else {
      navigate('/channels/@me');
    }
  }, [navigate]);

  const handleCloseDiscovery = useCallback(() => {
    setDiscoverySearch('');
    navigate('/channels/@me');
  }, [navigate]);

  const handleDiscoverySectionChange = useCallback((tab) => {
    setDiscoverySearch('');
    navigate(getDiscoveryPath(tab));
  }, [navigate]);

  useEffect(() => {
    setDiscoverySearch('');
  }, [discoveryTab]);

  useEffect(() => {
    const handleOpenDiscovery = (event) => {
      const requestedTab = event.detail?.tab;
      const tab = requestedTab === DISCOVERY_TAB.THEMES
        ? DISCOVERY_TAB.THEMES
        : requestedTab === DISCOVERY_TAB.DECORATIONS
          ? DISCOVERY_TAB.DECORATIONS
          : DISCOVERY_TAB.SERVERS;
      setDiscoverySearch('');
      setSelectedServer(null);
      setSelectedChat(null);
      navigate(getDiscoveryPath(tab));
    };

    window.addEventListener(OPEN_DISCOVERY_EVENT, handleOpenDiscovery);
    return () => window.removeEventListener(OPEN_DISCOVERY_EVENT, handleOpenDiscovery);
  }, [navigate]);

  const handleFriendsSelected = useCallback(() => {
    navigate('/channels/@me/friends');
  }, [navigate]);

  const handleFeedSelected = useCallback(() => {
    navigate('/channels/@me/feed');
  }, [navigate]);

  const handleCreateServerClick = useCallback(() => {
    setShowCreateServerModal(true);
  }, []);

  const handleCreateServer = useCallback(async (serverData) => {
    const newServer = await createServer({
      serverName: serverData.serverName,
      description: serverData.description || '',
      isPublic: serverData.isPublic || false,
    });

    if (serverData.avatarFile && newServer?.serverId) {
      try {
        await serverApi.uploadServerAvatar(newServer.serverId, serverData.avatarFile);
        await fetchServers();
      } catch (avatarError) {
        console.error('Error uploading server icon:', avatarError);
      }
    }

    setShowCreateServerModal(false);

    if (newServer?.serverId) {
      const channelPath = newServer.defaultChannelId
        ? `/server/${newServer.serverId}/channel/${newServer.defaultChannelId}`
        : `/server/${newServer.serverId}`;
      navigate(channelPath);
    }

    return newServer;
  }, [createServer, fetchServers, navigate]);

  const handleCloseCreateServerModal = useCallback(() => {
    setShowCreateServerModal(false);
  }, []);

  const handleSettingsClick = useCallback(() => {
    openSettings('account');
  }, [openSettings]);

  const handleNotificationsClick = useCallback(() => {
    setShowNotificationsModal((prev) => !prev);
  }, []);

  const handleCloseNotificationsModal = useCallback(() => {
    setShowNotificationsModal(false);
  }, []);

  const handleOpenNotification = useCallback(async (notification) => {
    const notificationId = notification.id || notification.Id;
    const targetChatId = notification.chatId || notification.ChatId;
    const targetServerId = notification.serverId || notification.ServerId;
    const isRead = notification.isRead ?? notification.IsRead;
    if (!isRead && notificationId) {
      await markAsRead(notificationId);
    }
    setShowNotificationsModal(false);
    if (targetChatId) {
      if (targetServerId) {
        navigate(`/server/${targetServerId}/channel/${targetChatId}`);
      } else {
        navigate(`/channels/@me/${targetChatId}`);
      }
    }
  }, [markAsRead, navigate]);

  const handleDeleteNotification = useCallback(async (e, notification) => {
    e.stopPropagation();
    const notificationId = notification.id || notification.Id;
    if (!notificationId) return;
    await deleteNotification(notificationId);
  }, [deleteNotification]);

  const handleMarkAllNotificationsAsRead = useCallback(async () => {
    if (markingAllNotificationsAsRead) return;
    try {
      setMarkingAllNotificationsAsRead(true);
      await markAllAsRead();
    } finally {
      setMarkingAllNotificationsAsRead(false);
    }
  }, [markAllAsRead, markingAllNotificationsAsRead]);

  /**
   * Server channel unread counters do not appear in DM-only `messageUnreadCountByChat` from ChatList hub,
   * so we must always sync read state once the chat is visible and listing/messages settle.
   * New realtime messages bump `messagesTailKey` in ChatRoom and re-trigger a debounced read.
   */
  const scheduleMarkChatNotificationsRead = useCallback(
    (explicitChatId) => {
      const targetId = explicitChatId || selectedChat?.chatId || selectedChat?.chat_id;
      if (!targetId) return;
      if (document.visibilityState !== 'visible') return;
      if (showFriends || showFeed || showDiscovery || showNotificationsModal) return;

      window.clearTimeout(markReadTimerRef.current);
      markReadTimerRef.current = window.setTimeout(async () => {
        try {
          await markChatAsRead(targetId);
        } catch (err) {
          console.error('Failed to auto-mark chat notifications as read', err);
        }
      }, 400);
    },
    [selectedChat, showFriends, showFeed, showDiscovery, showNotificationsModal, markChatAsRead]
  );

  useEffect(() => {
    return () => {
      window.clearTimeout(markReadTimerRef.current);
    };
  }, []);

  useEffect(() => {
    scheduleMarkChatNotificationsRead();
  }, [scheduleMarkChatNotificationsRead]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        scheduleMarkChatNotificationsRead();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [scheduleMarkChatNotificationsRead]);

  useEffect(() => {
    if (showNotificationsModal) {
      refreshNotifications();
      refreshUnreadCount();
    }
  }, [showNotificationsModal, refreshNotifications, refreshUnreadCount]);

  useEffect(() => {
    const handleEscape = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;

      if (showCreateServerModal) {
        e.preventDefault();
        setShowCreateServerModal(false);
        return;
      }
      if (isSettingsOpen) {
        e.preventDefault();
        closeSettings();
        return;
      }
      if (showNotificationsModal) {
        e.preventDefault();
        setShowNotificationsModal(false);
        return;
      }

      if (selectedChat && !showFriends && !showFeed && !showDiscovery) {
        e.preventDefault();
        handleCloseSelectedChat();
      }
    };

    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [
    showCreateServerModal,
    isSettingsOpen,
    closeSettings,
    showNotificationsModal,
    selectedChat,
    showFriends,
    showFeed,
    showDiscovery,
    handleCloseSelectedChat,
  ]);

  const activeServerForPermissions = serverDataFromPanel || selectedServer;
  const serverChannelPermissions = getServerPermissions(activeServerForPermissions);
  const isActiveServerOwner = checkIsServerOwner(activeServerForPermissions, user?.id);
  const userCanMuteMembers = canMuteMembers(serverChannelPermissions, isActiveServerOwner);

  const serverChannelCategories = useMemo(
    () => (serverDataFromPanel || serverData)?.categories
      ?? (serverDataFromPanel || serverData)?.Categories
      ?? [],
    [serverDataFromPanel, serverData],
  );

  return (
    <div className="home-page">
      <div className="home-content">
        <div className="main-layout">
          <ServerList 
            onServerSelected={handleServerSelected}
            selectedServerId={selectedServer?.serverId}
            onCreateServerClick={handleCreateServerClick}
            onSettingsClick={handleSettingsClick}
            onNotificationsClick={handleNotificationsClick}
            unreadNotificationsCount={unreadCount}
            unreadCountByServer={unreadCountByServer}
            notificationsPanelOpen={showNotificationsModal}
            userId={user?.id}
          />
          <div className="content-area">
            <ResizableSidebarShell>
              <div className="sidebar-panel-layout">
                <div className="sidebar-panel-layout__main">
                  {showDiscovery ? (
                    <DiscoverySidebar
                      activeSection={discoveryTab}
                      onSectionChange={handleDiscoverySectionChange}
                    />
                  ) : selectedServer ? (
                    <ServerPanel
                      selectedServer={selectedServer}
                      onChatSelected={handleChatSelected}
                      selectedChat={selectedChat}
                      onServerDataUpdated={handleServerDataUpdated}
                      unreadCountByChat={notificationUnreadCountByChat}
                      openEventId={pendingOpenEventId}
                      onOpenEventHandled={() => {
                        setPendingOpenEventId(null);
                        if (eventId && serverId) {
                          navigate(`/server/${serverId}`, { replace: true });
                        }
                      }}
                    />
                  ) : (
                    <ChatList
                      onChatSelected={handleChatSelected}
                      onFriendsSelected={handleFriendsSelected}
                      onFeedSelected={handleFeedSelected}
                      selectedChatId={selectedChat?.chatId || selectedChat?.chat_id}
                      unreadCountByChat={messageUnreadCountByChat}
                      chats={chats}
                      searchResults={searchResults}
                      isSearching={isSearching}
                      isLoading={isLoading}
                      searchUsers={searchUsers}
                      createPrivateChat={createPrivateChat}
                      pinChat={pinChat}
                      unpinChat={unpinChat}
                      reorderPinnedChats={reorderPinnedChats}
                    />
                  )}
                </div>
                <UserPanel
                  userId={user?.id || user?.userId || user?.Id}
                  username={user?.username || user?.UserName || user?.userName}
                  serverId={selectedServer?.serverId ?? selectedServer?.ServerId ?? null}
                />
              </div>
            </ResizableSidebarShell>
            <div className="main-area">
              {showFriends ? (
                <FriendsPanel 
                  onStartChat={async (userId) => {
                    try {
                      await createPrivateChat(userId);
                    } catch (error) {
                      console.error('Error creating private chat:', error);
                    }
                  }}
                />
              ) : showFeed ? (
                <FeedPanel />
              ) : showDiscovery ? (
                <DiscoveryMainPanel
                  activeSection={discoveryTab}
                  searchQuery={discoverySearch}
                  onSearchChange={setDiscoverySearch}
                  onServerSelected={handleServerSelected}
                  onClose={handleCloseDiscovery}
                  onSectionChange={handleDiscoverySectionChange}
                />
                  ) : selectedChat ? (
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', height: '100%' }}>
                  {/* Check if it's a voice channel */}
                  {isVoiceChannel(selectedChat) ? (
                    <VoiceCallView
                      channelId={selectedChat.chatId || selectedChat.chat_id}
                      channelName={selectedChat.groupName || selectedChat.name || selectedChat.Name || selectedChat.username}
                      userId={user?.id || user?.userId}
                      userName={user?.username || user?.name}
                      onClose={handleCloseSelectedChat}
                      serverId={selectedServer?.serverId}
                      serverOwnerId={selectedServer?.ownerId ?? selectedServer?.OwnerId}
                      canMuteMembers={userCanMuteMembers}
                      userPermissions={serverChannelPermissions}
                      isServerOwner={isActiveServerOwner}
                      serverChannelCategories={serverChannelCategories}
                      serverChannelFallback={selectedChat}
                    />
                  ) : isIdeasBoardChannel(selectedChat) ? (
                    <IdeasBoardView
                      channelId={selectedChat.chatId || selectedChat.chat_id}
                      channelName={selectedChat.groupName || selectedChat.name || selectedChat.Name || selectedChat.username}
                      serverId={selectedServer?.serverId}
                      userId={user?.id || user?.userId}
                      canCreate={canSendMessages(serverChannelPermissions, isActiveServerOwner)}
                      canModerate={canManageMessages(serverChannelPermissions, isActiveServerOwner)}
                    />
                  ) : isNewsChannel(selectedChat) ? (
                    <NewsChannelView
                      serverId={selectedServer?.serverId}
                      channelName={selectedChat.groupName || selectedChat.name || selectedChat.Name || 'Новости'}
                      canCreate={canSendMessages(serverChannelPermissions, isActiveServerOwner)}
                    />
                  ) : (
                    <ChatRoom
                      key={selectedChat.chatId || selectedChat.chat_id}
                      chatId={selectedChat.chatId || selectedChat.chat_id}
                      groupName={selectedChat.groupName || selectedChat.username}
                      isGroupChat={selectedChat.isGroupChat}
                      isSavedMessages={Boolean(selectedChat.isSavedMessages ?? selectedChat.IsSavedMessages)}
                      savedMessagesChatId={savedMessagesChatId}
                      isServerChat={selectedServer ? true : false}
                      chatTypeId={selectedChat.chatTypeId}
                      userId={user?.id}
                      userPermissions={serverChannelPermissions}
                      isServerOwner={isActiveServerOwner}
                      serverId={selectedServer?.serverId}
                      serverOwnerId={selectedServer?.ownerId ?? selectedServer?.OwnerId}
                      serverChannelCategories={serverChannelCategories}
                      serverChannelFallback={selectedChat}
                      onJoinVoiceChannel={handleJoinVoiceChannel}
                      activeChatCall={activeChatCall}
                      onEndChatCall={handleEndChatCall}
                      onMessagesActivity={scheduleMarkChatNotificationsRead}
                      isPinned={Boolean(selectedChat.isPinned ?? selectedChat.IsPinned)}
                      peerAvatarDecoration={selectedChat.avatarDecoration ?? selectedChat.AvatarDecoration ?? null}
                      pinChat={pinChat}
                      unpinChat={unpinChat}
                    />
                  )}
                </div>
              ) : selectedServer ? (
                <div className="no-chat-selected">
                  <h4>Выберите канал для начала общения</h4>
                  <p>Список каналов находится в левой панели</p>
                </div>
              ) : (
                <div className="no-selection">
                  <h3>Добро пожаловать в Whithin Messenger!</h3>
                  <p>Выберите сервер или чат для начала общения</p>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {showServerSettings && (
        <div className="server-settings-overlay">
          <ServerSettingsPage />
        </div>
      )}

      <CreateServerModal
        isOpen={showCreateServerModal}
        onClose={handleCloseCreateServerModal}
        onCreate={handleCreateServer}
      />

      <NotificationsModal
        isOpen={showNotificationsModal}
        onClose={handleCloseNotificationsModal}
        notifications={notifications}
        loading={notificationsLoading}
        error={notificationsError}
        unreadCount={unreadCount}
        onOpenNotification={handleOpenNotification}
        onDeleteNotification={handleDeleteNotification}
        onMarkAllAsRead={handleMarkAllNotificationsAsRead}
        markingAllAsRead={markingAllNotificationsAsRead}
      />

      {incomingCall && !isElectronDesktop() && (
        <div className="global-incoming-call-overlay">
          <div className="global-incoming-call-card">
            <div className="global-incoming-call-avatar-wrap">
              <UserAvatar
                username={incomingCall.callerName}
                avatarUrl={incomingCall.avatarUrl}
                avatarColor={incomingCall.avatarColor}
                size={80}
                className="global-incoming-call-avatar"
              />
            </div>
            <div className="global-incoming-call-user">{incomingCall.callerName}</div>
            {incomingCall.chatName && incomingCall.chatName !== incomingCall.callerName ? (
              <div className="global-incoming-call-chat-name">{incomingCall.chatName}</div>
            ) : null}
            <div className="global-incoming-call-text">Входящий звонок...</div>
            <div className="global-incoming-call-actions">
              <button
                type="button"
                className="global-incoming-call-button decline"
                onClick={handleDeclineIncomingCall}
                title="Отклонить"
              >
                <CallEnd style={{ fontSize: '20px' }} />
              </button>
              <button
                type="button"
                className="global-incoming-call-button accept"
                onClick={handleAcceptIncomingCall}
                title="Принять"
              >
                <Call style={{ fontSize: '20px' }} />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default memo(HomePage);
