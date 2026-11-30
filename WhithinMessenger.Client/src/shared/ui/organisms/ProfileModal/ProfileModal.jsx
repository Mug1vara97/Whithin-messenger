import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import CloseIcon from '@mui/icons-material/Close';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import AddIcon from '@mui/icons-material/Add';
import ChatBubbleOutlineIcon from '@mui/icons-material/ChatBubbleOutline';
import ThumbUpAltOutlinedIcon from '@mui/icons-material/ThumbUpAltOutlined';
import InsertDriveFileOutlinedIcon from '@mui/icons-material/InsertDriveFileOutlined';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import CalendarTodayOutlinedIcon from '@mui/icons-material/CalendarTodayOutlined';
import ArticleOutlinedIcon from '@mui/icons-material/ArticleOutlined';
import { chatApi } from '../../../../entities/chat/api/chatApi';
import { userApi } from '../../../../entities/user/api';
import { feedApi, formatFeedTime } from '../../../../entities/feed';
import { resolvePostTitle } from '../../../../widgets/feed-panel/ui/feedFormat';
import { MEDIA_BASE_URL } from '../../../lib/constants/apiEndpoints';
import { useAuthContext } from '../../../lib/contexts/AuthContext';
import { useProfileActivity } from '../../../lib/hooks/useDesktopActivity';
import { PROFILE_UPDATED_EVENT } from '../../../lib/contexts/ProfileModalContext';
import { getOwnStatusLabel, getUserStatusColor, getUserStatusLabel, normalizeUserStatus } from '../../../lib/utils/userStatus';
import {
  applyDescriptionPatch,
  mergeProfileState,
  normalizeProfilePayload,
} from '../../../lib/utils/profilePatchHelpers';
import {
  getCachedProfileAbout,
  setCachedProfileAbout,
} from '../../../lib/utils/profileAboutCache';
import { resolveUserDisplayName, resolveAvatarInitial } from '../../../lib/utils/userDisplayNameHelpers';
import UserNameplate from '../../atoms/UserNameplate';
import { resolveAvatarDecorationUrl } from '../../../lib/utils/avatarDecorationHelpers';
import AvatarDecorationMedia from '../../atoms/UserAvatar/AvatarDecorationMedia';
import ImagePreview from '../../molecules/ImagePreview/ImagePreview';
import { buildMediaUrl, downloadMediaFile } from '../../../lib/utils/urlHelpers';
import CreateFeedPostModal from '../../../../widgets/feed-panel/ui/CreateFeedPostModal';
import ProfileActivity from './ProfileActivity';
import './ProfileModal.css';

const MAX_BIO_LENGTH = 190;

/** First non-empty trimmed about-me among candidates (empty string does not win). */
const pickAboutText = (...candidates) => {
  for (const value of candidates) {
    if (value == null) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return '';
};

const resolveMediaUrl = (path) => {
  if (!path) return null;
  if (path.startsWith('http')) return path;
  return `${MEDIA_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;
};

const isBannerImage = (banner) =>
  banner && (banner.startsWith('/uploads/') || banner.startsWith('http'));

const formatFileSize = (bytes) => {
  const size = Number(bytes) || 0;
  if (size < 1024) return `${size} Б`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} КБ`;
  return `${(size / (1024 * 1024)).toFixed(1)} МБ`;
};

const formatRelativeTime = (timestamp) => {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return formatFeedTime(timestamp);
  const diffMs = Date.now() - date.getTime();
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return 'только что';
  if (minutes < 60) return `${minutes} мин. назад`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ч назад`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} дн. назад`;
  return formatFeedTime(timestamp);
};

const ProfileModal = ({
  isOpen,
  onClose,
  userId,
  username,
  isOwnProfile = true,
  desktopActivity,
  initialStatus = null,
  initialDescription = null,
  onOpenSettings,
  onProfileUpdated,
}) => {
  const [profile, setProfile] = useState(null);
  /** Canonical about-me shown in the profile viewer (not tied to editor draft races). */
  const [aboutText, setAboutText] = useState('');
  const [bioDraft, setBioDraft] = useState('');
  const [isEditingBio, setIsEditingBio] = useState(false);
  const [isSavingBio, setIsSavingBio] = useState(false);
  const [bioError, setBioError] = useState('');
  const [copyHint, setCopyHint] = useState('');
  const [profilePosts, setProfilePosts] = useState([]);
  const [postsError, setPostsError] = useState('');
  const [postsLoading, setPostsLoading] = useState(false);
  const [previewMedia, setPreviewMedia] = useState(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [messagePending, setMessagePending] = useState(false);
  const [messageError, setMessageError] = useState('');
  const { user } = useAuthContext();
  const sharedActivity = useProfileActivity(userId, isOpen && !(isOwnProfile && desktopActivity?.supported));
  const activity = isOwnProfile && desktopActivity?.supported ? desktopActivity.activity : sharedActivity;
  const navigate = useNavigate();
  const aboutTextRef = useRef('');
  const closeButtonRef = useRef(null);
  const postsRequest = useRef(0);
  const messageRequest = useRef(0);
  const onProfileUpdatedRef = useRef(onProfileUpdated);
  onProfileUpdatedRef.current = onProfileUpdated;

  const profileUserId = profile?.userId ?? profile?.UserId;
  const profileMatchesUser =
    profileUserId != null &&
    userId != null &&
    String(profileUserId).toLowerCase() === String(userId).toLowerCase();
  const activeProfile = profileMatchesUser ? profile : null;

  const login = activeProfile?.username?.trim() || '';
  const profileDisplayName = activeProfile?.displayName ?? activeProfile?.DisplayName ?? null;
  const openerVisibleName = (username || '').trim();
  const visibleName = (() => {
    if (isOwnProfile) {
      if (activeProfile) {
        return resolveUserDisplayName({
          displayName: profileDisplayName,
          username: login,
        });
      }
      return resolveUserDisplayName({
        displayName: user?.displayName ?? user?.DisplayName,
        username: login || openerVisibleName,
        fallback: openerVisibleName || 'Пользователь',
      });
    }

    if (openerVisibleName) {
      return openerVisibleName;
    }

    if (activeProfile) {
      return resolveUserDisplayName({
        displayName: profileDisplayName,
        username: login,
      });
    }

    return 'Пользователь';
  })();
  const avatarInitial = resolveAvatarInitial({
    displayName: profileDisplayName,
    login,
    fallback: username || 'П',
  });
  const accentColor = activeProfile?.avatarColor || 'var(--primary, #5865f2)';
  const status = activeProfile?.status ?? initialStatus;
  const statusLabel = status == null ? null : isOwnProfile ? getOwnStatusLabel(status) : getUserStatusLabel(status);

  const bannerStyle = useMemo(() => {
    const banner = activeProfile?.banner;
    if (isBannerImage(banner)) {
      return {
        backgroundImage: `url(${resolveMediaUrl(banner)})`,
        backgroundColor: 'transparent',
      };
    }
    return { '--profile-cover-color': banner?.startsWith('#') ? banner : accentColor };
  }, [activeProfile?.banner, accentColor]);

  const applyAboutText = useCallback((text, { cache = true } = {}) => {
    const next = text == null ? '' : String(text).trim();
    aboutTextRef.current = next;
    setAboutText(next);
    setBioDraft(next);
    setProfile((prev) => (prev ? { ...prev, description: next || null } : prev));
    if (cache && userId) {
      setCachedProfileAbout(userId, next);
    }
  }, [userId]);

  const loadPosts = useCallback(async () => {
    if (!userId) return;
    const request = ++postsRequest.current;
    setPostsLoading(true);
    setPostsError('');
    try {
      const posts = await feedApi.getUserPosts(userId);
      if (request === postsRequest.current) setProfilePosts(posts);
    } catch (error) {
      if (request !== postsRequest.current) return;
      setProfilePosts([]);
      setPostsError(
        error?.response?.data?.error ||
          (error?.response?.status === 403
            ? 'Публикации видны только друзьям'
            : 'Не удалось загрузить публикации'),
      );
    } finally {
      if (request === postsRequest.current) setPostsLoading(false);
    }
  }, [userId]);

  // Load profile once per open/userId. Keep about-me on a dedicated state so
  // callback identity changes / soft profile-load events cannot clear it.
  useEffect(() => {
    if (!isOpen || !userId) return undefined;

    let cancelled = false;
    const seeded = pickAboutText(initialDescription, getCachedProfileAbout(userId));
    aboutTextRef.current = seeded;
    setAboutText(seeded);
    setBioDraft(seeded);
    setProfile({
      userId,
      ...(initialStatus != null ? { status: normalizeUserStatus(initialStatus) } : {}),
      ...(seeded ? { description: seeded } : {}),
    });
    setCopyHint('');
    setIsEditingBio(false);
    setBioError('');
    setComposerOpen(false);

    (async () => {
      try {
        const data = await userApi.getProfile(userId);
        if (cancelled) return;

        const normalized = normalizeProfilePayload(data) || {};
        const next = {
          ...data,
          ...normalized,
          userId: normalized.userId ?? data?.userId ?? data?.UserId ?? userId,
          status: normalized.status ?? data?.status ?? data?.Status,
          createdAt: normalized.createdAt ?? data?.createdAt ?? data?.CreatedAt,
        };

        const fromApi = pickAboutText(
          data?.description,
          data?.Description,
          normalized.description,
          normalized.Description,
          next.description,
          next.Description,
        );
        const resolved = pickAboutText(fromApi, aboutTextRef.current, seeded);
        next.description = resolved || null;

        setProfile(next);
        aboutTextRef.current = resolved;
        setAboutText(resolved);
        setBioDraft(resolved);
        if (resolved) {
          setCachedProfileAbout(userId, resolved);
        }

        // Soft sync for avatars/names only — never push empty about-me.
        const syncPayload = { ...next, changedFields: ['profile-load'] };
        delete syncPayload.description;
        delete syncPayload.Description;
        if (resolved) {
          syncPayload.description = resolved;
        }
        onProfileUpdatedRef.current?.(syncPayload);
      } catch (error) {
        console.error('Error loading profile:', error);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isOpen, userId, initialStatus, initialDescription]);

  useEffect(() => {
    setMessagePending(false);
    setMessageError('');
    return () => { messageRequest.current += 1; };
  }, [isOpen, userId]);

  useEffect(() => {
    if (isOpen) return;
    setProfile(null);
    setAboutText('');
    aboutTextRef.current = '';
    setBioDraft('');
    setCopyHint('');
    setIsEditingBio(false);
    setBioError('');
    setProfilePosts([]);
    setPreviewMedia(null);
    setComposerOpen(false);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !userId) {
      return undefined;
    }

    const handleProfileUpdated = (event) => {
      const patch = event.detail;
      if (
        !patch?.userId ||
        String(patch.userId).toLowerCase() !== String(userId).toLowerCase()
      ) {
        return;
      }

      const changedFields = Array.isArray(patch.changedFields)
        ? patch.changedFields.map((field) => String(field).toLowerCase())
        : Array.isArray(patch.ChangedFields)
          ? patch.ChangedFields.map((field) => String(field).toLowerCase())
          : [];
      const descriptionExplicitlyChanged = changedFields.includes('description');
      const incomingText = pickAboutText(patch?.description, patch?.Description);

      setProfile((prev) => {
        const nextPatch = { ...patch };
        delete nextPatch.changedFields;
        delete nextPatch.ChangedFields;
        delete nextPatch.description;
        delete nextPatch.Description;

        const merged = mergeProfileState(prev, nextPatch);
        const nextDescription = applyDescriptionPatch(
          prev?.description ?? prev?.Description ?? aboutTextRef.current,
          patch,
        );
        return { ...merged, description: nextDescription || null };
      });

      if (descriptionExplicitlyChanged) {
        applyAboutText(incomingText);
      } else if (incomingText) {
        applyAboutText(pickAboutText(aboutTextRef.current, incomingText));
      }
    };

    window.addEventListener(PROFILE_UPDATED_EVENT, handleProfileUpdated);
    return () => window.removeEventListener(PROFILE_UPDATED_EVENT, handleProfileUpdated);
  }, [isOpen, userId, applyAboutText]);

  useEffect(() => {
    if (!isOpen || !userId) {
      setProfilePosts([]);
      setPostsError('');
      return undefined;
    }

    setProfilePosts([]);
    void loadPosts();
    return () => { postsRequest.current += 1; };
  }, [isOpen, userId, loadPosts]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const opener = document.activeElement;
    closeButtonRef.current?.focus({ preventScroll: true });
    return () => {
      if (document.activeElement === document.body && opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;

    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !composerOpen && !previewMedia) onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose, composerOpen, previewMedia]);

  const handleSaveBio = async () => {
    if (!isOwnProfile || !userId) return;
    setIsSavingBio(true);
    setBioError('');
    try {
      const result = await userApi.updateDescription(userId, bioDraft.trim());
      const nextDescription = pickAboutText(
        result?.description,
        result?.Description,
        bioDraft,
      );
      applyAboutText(nextDescription);
      setIsEditingBio(false);
      onProfileUpdated?.({
        ...profile,
        userId,
        description: nextDescription || null,
        changedFields: ['description'],
      });
    } catch (error) {
      setBioError(error.message || 'Не удалось сохранить описание');
    } finally {
      setIsSavingBio(false);
    }
  };

  const handleCopyId = async () => {
    if (!userId) return;
    try {
      await navigator.clipboard.writeText(String(userId));
      setCopyHint('Скопировано');
      window.setTimeout(() => setCopyHint(''), 2000);
    } catch {
      setCopyHint('Ошибка');
    }
  };

  const handleOpenChat = async () => {
    if (!userId || isOwnProfile || messagePending) return;
    const request = ++messageRequest.current;
    setMessagePending(true);
    setMessageError('');
    try {
      const { chatId } = await chatApi.createPrivateChat(user?.id, userId);
      if (request !== messageRequest.current) return;
      if (!chatId) throw new Error('Missing chat ID');
      onClose();
      navigate(`/channels/@me/${chatId}`);
    } catch {
      if (request === messageRequest.current) setMessageError('Не удалось открыть чат. Попробуйте ещё раз.');
    } finally {
      if (request === messageRequest.current) setMessagePending(false);
    }
  };

  const handleDeletePost = async (postId) => {
    if (!isOwnProfile || !userId || !postId) return;
    if (!window.confirm('Удалить этот пост?')) return;
    try {
      await feedApi.deletePost(postId);
      setProfilePosts((prev) => prev.filter((post) => post.id !== postId));
    } catch (error) {
      setPostsError(error?.response?.data?.error || 'Не удалось удалить пост');
    }
  };

  const memberSince = activeProfile?.createdAt
    ? new Date(activeProfile.createdAt).toLocaleDateString('ru-RU', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      })
    : null;

  if (!isOpen) return null;

  const avatarUrl = resolveMediaUrl(activeProfile?.avatar);
  const avatarDecorationUrl = resolveAvatarDecorationUrl(activeProfile?.avatarDecoration);
  const hasAvatarDecoration = Boolean(avatarDecorationUrl);

  const renderPostAttachments = (post) => {
    const attachments = post.attachments || [];
    if (!attachments.length) return null;

    const images = attachments.filter((item) => item.contentType?.startsWith('image/'));
    const videos = attachments.filter((item) => item.contentType?.startsWith('video/'));
    const files = attachments.filter(
      (item) => !item.contentType?.startsWith('image/') && !item.contentType?.startsWith('video/'),
    );

    return (
      <div className="profile-wall__attachments">
        {images.length > 0 ? (
          <div
            className={`profile-wall__media-grid profile-wall__media-grid--${Math.min(images.length, 4)}`}
          >
            {images.map((item) => (
              <button
                key={item.id}
                type="button"
                className="profile-wall__media-item"
                onClick={() => setPreviewMedia(item)}
              >
                <img src={buildMediaUrl(item.filePath)} alt={item.originalFileName} />
              </button>
            ))}
          </div>
        ) : null}

        {videos.map((item) => (
          <video
            key={item.id}
            className="profile-wall__video"
            src={buildMediaUrl(item.filePath)}
            controls
            preload="metadata"
          />
        ))}

        {files.map((item) => {
          const displayName =
            item.originalFileName ||
            item.fileName ||
            (typeof item.filePath === 'string' ? item.filePath.split('/').pop() : '') ||
            'file';
          return (
          <button
            key={item.id}
            type="button"
            className="profile-wall__file"
            onClick={() => downloadMediaFile(item.filePath, displayName)}
          >
            <InsertDriveFileOutlinedIcon sx={{ fontSize: 18 }} />
            <span className="profile-wall__file-meta">
              <span className="profile-wall__file-name" title={displayName}>{displayName}</span>
              <span className="profile-wall__file-size">{formatFileSize(item.fileSize)}</span>
            </span>
          </button>
          );
        })}
      </div>
    );
  };

  const displayAboutText = pickAboutText(
    aboutText,
    aboutTextRef.current,
    initialDescription,
    getCachedProfileAbout(userId),
  );
  const hasAboutText = Boolean(displayAboutText);

  const bioPanel = (
    <>
      <div className="profile-hero__bio-head">
        <span className="profile-hero__bio-label">О себе</span>
        {isOwnProfile && !isEditingBio ? (
          <button
            type="button"
            className="profile-modal__text-btn"
            onClick={() => {
              setBioDraft(displayAboutText);
              setIsEditingBio(true);
            }}
          >
            {hasAboutText ? 'Изменить' : 'Добавить'}
          </button>
        ) : null}
      </div>

      {isOwnProfile && isEditingBio ? (
        <div className="profile-modal__bio-edit">
          <textarea
            className="profile-modal__bio-input"
            aria-label="О себе"
            value={bioDraft}
            maxLength={MAX_BIO_LENGTH}
            placeholder="Расскажите немного о себе..."
            onChange={(e) => setBioDraft(e.target.value)}
            rows={4}
          />
          <div className="profile-modal__bio-footer">
            <span className="profile-modal__bio-count">
              {bioDraft.length}/{MAX_BIO_LENGTH}
            </span>
            <div className="profile-modal__bio-actions">
              <button
                type="button"
                className="profile-modal__btn profile-modal__btn--ghost"
                onClick={() => {
                  setIsEditingBio(false);
                  setBioDraft(displayAboutText);
                  setBioError('');
                }}
              >
                Отмена
              </button>
              <button
                type="button"
                className="profile-modal__btn profile-modal__btn--primary"
                disabled={isSavingBio}
                onClick={handleSaveBio}
              >
                {isSavingBio ? 'Сохранение…' : 'Сохранить'}
              </button>
            </div>
          </div>
          {bioError ? <p className="profile-modal__error">{bioError}</p> : null}
        </div>
      ) : (
        <p className={`profile-modal__bio ${!hasAboutText ? 'is-empty' : ''}`}>
          {hasAboutText
            ? displayAboutText
            : isOwnProfile
              ? 'Добавьте описание, чтобы друзья знали вас лучше.'
              : 'Нет описания'}
        </p>
      )}
    </>
  );

  return (
    <div className="profile-modal">
      <div className="profile-modal__backdrop" onClick={onClose} aria-hidden="true" />
      <div className="profile-modal__shell" role="dialog" aria-modal="true" aria-label={`Профиль: ${visibleName}`}>
        <header className="profile-hero">
          <div className="profile-hero__banner" style={bannerStyle}>
            <button ref={closeButtonRef} type="button" className="profile-modal__close" onClick={onClose} aria-label="Закрыть профиль">
              <CloseIcon fontSize="small" />
            </button>
          </div>
          <div className="profile-hero__identity">
            <div className="profile-hero__avatar" style={{ '--profile-avatar-color': accentColor }}>
              <div className="profile-hero__avatar-image">
                {avatarUrl ? <img src={avatarUrl} alt="" /> : <span>{avatarInitial}</span>}
              </div>
              {hasAvatarDecoration && (
                <div className="profile-hero__decoration" aria-hidden="true">
                  <AvatarDecorationMedia src={avatarDecorationUrl} className="profile-modal__avatar-decoration" />
                </div>
              )}
            </div>
            <div className="profile-hero__person">
              <UserNameplate nameplate={activeProfile?.nameplate} className="profile-hero__nameplate">
                <div className="profile-hero__nameplate-body">
                  <h1 className="profile-hero__name">{visibleName}</h1>
                  {activeProfile?.isBot || activeProfile?.IsBot ? (
                    <span className="profile-hero__bot-badge" title="Бот">
                      BOT
                    </span>
                  ) : null}
                </div>
              </UserNameplate>
              {(login || statusLabel) && (
                <div className="profile-hero__details">
                  {login && <span className="profile-hero__handle" title={`@${login}`}>@{login}</span>}
                  {statusLabel && (
                    <span className="profile-hero__presence">
                      <span className="profile-hero__presence-dot" style={{ backgroundColor: getUserStatusColor(status) }} />
                      {statusLabel}
                    </span>
                  )}
                </div>
              )}
            </div>
            <div className="profile-hero__actions">
              {isOwnProfile && onOpenSettings && (
                <button type="button" className="profile-modal__btn profile-modal__btn--ghost" onClick={() => {
                  onClose();
                  onOpenSettings('appearance');
                }}>
                  <EditOutlinedIcon sx={{ fontSize: 17 }} />
                  <span>Редактировать профиль</span>
                </button>
              )}
              {!isOwnProfile && userId && (
                <button type="button" className="profile-modal__btn profile-modal__btn--primary" disabled={messagePending} onClick={handleOpenChat}>
                  <ChatBubbleOutlineIcon sx={{ fontSize: 17 }} />
                  {messagePending ? 'Открываем чат…' : 'Написать'}
                </button>
              )}
            </div>
            {messageError && <p className="profile-modal__error profile-hero__error" role="alert">{messageError}</p>}
          </div>
        </header>

        <div className="profile-modal__body">
          <aside className="profile-modal__aside">
            <ProfileActivity activity={activity} settings={isOwnProfile ? desktopActivity : null} />
            <section className="profile-modal__panel">{bioPanel}</section>
            {(memberSince || userId) && (
              <section className="profile-modal__panel" aria-label="Сведения об аккаунте">
                <div className="profile-modal__info-list">
                  {memberSince ? (
                    <div className="profile-modal__info-row">
                      <CalendarTodayOutlinedIcon sx={{ fontSize: 17 }} />
                      <div>
                        <div className="profile-modal__info-label">В Whithin с</div>
                        <div className="profile-modal__info-value">{memberSince}</div>
                      </div>
                    </div>
                  ) : null}
                  {userId && (
                    <button type="button" className="profile-modal__copy-id" onClick={handleCopyId}>
                      <ContentCopyIcon sx={{ fontSize: 16 }} />
                      <span aria-live="polite">{copyHint || 'Скопировать ID'}</span>
                    </button>
                  )}
                </div>
              </section>
            )}
          </aside>
          <section className="profile-wall">
            <div className="profile-wall__card-head">
              <h2 className="profile-wall__card-title">Публикации</h2>
              {isOwnProfile && profilePosts.length > 0 && (
                <button type="button" className="profile-modal__btn profile-modal__btn--primary" onClick={() => setComposerOpen(true)}>
                  <AddIcon sx={{ fontSize: 18 }} /> Создать пост
                </button>
              )}
            </div>

            {postsLoading ? (
              <div className="profile-wall__empty" role="status">Загрузка публикаций…</div>
            ) : profilePosts.length === 0 ? (
              <div className="profile-wall__empty">
                <span className="profile-wall__empty-icon"><ArticleOutlinedIcon sx={{ fontSize: 23 }} /></span>
                <strong>{postsError || 'Пока нет публикаций'}</strong>
                {!postsError && isOwnProfile && (
                  <>
                    <p>Поделитесь новостью, фото или ссылкой.</p>
                    <button type="button" className="profile-modal__btn profile-modal__btn--primary" onClick={() => setComposerOpen(true)}>
                      <AddIcon sx={{ fontSize: 18 }} /> Создать пост
                    </button>
                  </>
                )}
              </div>
            ) : (
              <div className="profile-wall__feed">
                {postsError && <p className="profile-modal__error" role="alert">{postsError}</p>}
                {profilePosts.map((post) => (
                  <article
                    key={post.id}
                    className="profile-wall__post"
                  >
                    <div className="profile-wall__post-top">
                      <div className="profile-wall__post-author">
                        {avatarUrl ? (
                          <img
                            src={avatarUrl}
                            alt=""
                            className="profile-wall__post-avatar"
                          />
                        ) : (
                          <div
                            className="profile-wall__post-avatar profile-wall__post-avatar--fallback"
                            style={{ backgroundColor: accentColor }}
                          >
                            {avatarInitial}
                          </div>
                        )}
                        <div className="profile-wall__post-author-meta">
                          <span className="profile-wall__post-name">{visibleName}</span>
                          <span className="profile-wall__post-time">
                            {formatRelativeTime(post.createdAt)}
                            {post.scope === 'server'
                              ? ` · ${post.serverName || 'сервер'}`
                              : ''}
                          </span>
                        </div>
                      </div>
                      {isOwnProfile ? (
                        <button
                          type="button"
                          className="profile-wall__post-more"
                          aria-label="Удалить пост"
                          title="Удалить пост"
                          onClick={() => void handleDeletePost(post.id)}
                        >
                          <DeleteOutlineIcon sx={{ fontSize: 19 }} />
                        </button>
                      ) : null}
                    </div>

                    <button type="button" className="profile-wall__post-text profile-wall__post-title" onClick={() => {
                      onClose?.();
                      navigate(`/channels/@me/feed/${post.id}`);
                    }}>
                      {resolvePostTitle(post)}
                    </button>
                    {post.text ? (
                      <p className="profile-wall__post-text profile-wall__post-preview">
                        {post.text}
                      </p>
                    ) : null}
                    {renderPostAttachments(post)}

                    <div className="profile-wall__post-stats">
                      <span className="profile-wall__stat">
                        <ThumbUpAltOutlinedIcon sx={{ fontSize: 16 }} />
                        {Number(post.likesCount || 0) - Number(post.dislikesCount || 0)}
                      </span>
                      <span className="profile-wall__stat">
                        <ChatBubbleOutlineIcon sx={{ fontSize: 16 }} />
                        {post.commentsCount || 0}
                      </span>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      <ImagePreview
        mediaFile={previewMedia}
        isOpen={Boolean(previewMedia)}
        onClose={() => setPreviewMedia(null)}
      />

      <CreateFeedPostModal
        isOpen={composerOpen}
        onClose={() => setComposerOpen(false)}
        onCreated={() => {
          setComposerOpen(false);
          void loadPosts();
        }}
      />
    </div>
  );
};

export default ProfileModal;
