import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { buildMediaUrl, downloadMediaFile } from '../../../lib/utils/urlHelpers';
import {
  readMediaFileDuration,
  readCachedAudioDuration,
} from '../../../lib/utils/probeAudioDuration';
import ImagePreview from '../ImagePreview/ImagePreview';
import AudioMessage from '../AudioMessage/AudioMessage';
import VideoPlayer from './VideoPlayer';
import ImageIcon from '@mui/icons-material/Image';
import VideocamIcon from '@mui/icons-material/Videocam';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import DownloadIcon from '@mui/icons-material/Download';
import FolderZipIcon from '@mui/icons-material/FolderZip';
import InsertDriveFileIcon from '@mui/icons-material/InsertDriveFile';
import './MediaFile.css';

let activeVideoNote = null;

function formatVideoNoteTime(seconds) {
  const total = Math.ceil(Math.max(0, seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function VideoNoteCircle({ src, poster, onPlaybackFailed }) {
  const videoRef = useRef(null);
  const playButtonRef = useRef(null);
  const ringProgressRef = useRef(null);
  const ringHandleRef = useRef(null);
  const timeRef = useRef(null);
  const scrub = useRef(null);
  const playingRef = useRef(false);
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState(0);
  const [ended, setEnded] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [duration, setDuration] = useState(0);
  const [seeking, setSeeking] = useState(false);
  const showSkeleton = loading && !poster;

  const collapse = useCallback(() => {
    scrub.current = null;
    setSeeking(false);
    videoRef.current?.pause();
    setExpanded(false);
  }, []);

  const syncRingDash = useCallback((p) => {
    const fraction = Math.min(1, Math.max(0, p));
    ringHandleRef.current?.style.setProperty('rotate', `${fraction * 360}deg`);
    const arc = ringProgressRef.current;
    if (arc) {
      arc.style.strokeDashoffset = String(100 * (1 - fraction));
      arc.style.visibility = fraction > 0 ? '' : 'hidden';
    }
    const time = arc && timeRef.current;
    const duration = videoRef.current?.duration;
    if (time && Number.isFinite(duration)) {
      const label = formatVideoNoteTime(duration * (1 - fraction));
      if (time.textContent !== label) time.textContent = label;
    }
  }, []);

  useEffect(() => {
    const v = videoRef.current;
    return () => {
      if (activeVideoNote?.video === v) activeVideoNote = null;
      v?.pause();
    };
  }, []);

  useLayoutEffect(() => {
    if (playing) return;
    syncRingDash(progress);
  }, [progress, playing, expanded, syncRingDash]);

  useEffect(() => {
    if (!loading) return undefined;
    const t = window.setTimeout(() => setLoading(false), 12000);
    return () => window.clearTimeout(t);
  }, [loading, src]);

  const markReady = useCallback(() => {
    setLoading(false);
  }, []);

  const handleTimeUpdate = useCallback(() => {
    const v = videoRef.current;
    if (!v?.duration || !Number.isFinite(v.duration) || v.duration <= 0) return;
    const p = Math.min(1, v.currentTime / v.duration);
    if (!playingRef.current && scrub.current == null) {
      setProgress(p);
      syncRingDash(p);
    }
  }, [syncRingDash]);

  /** Плавное кольцо: во время воспроизведения dashoffset только через rAF (не timeupdate). */
  useEffect(() => {
    if (!playing) return undefined;
    let frameId = 0;
    let stopped = false;
    const tick = () => {
      if (stopped) return;
      const v = videoRef.current;
      if (scrub.current == null && v?.duration && Number.isFinite(v.duration) && v.duration > 0) {
        const p = Math.min(1, v.currentTime / v.duration);
        syncRingDash(p);
      }
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => {
      stopped = true;
      cancelAnimationFrame(frameId);
    };
  }, [playing, syncRingDash]);

  const handleClick = useCallback(
    (e) => {
      e.preventDefault();
      e.stopPropagation();
      const v = videoRef.current;
      if (!v) return;
      if (v.ended) {
        v.currentTime = 0;
        setEnded(false);
        setProgress(0);
      }
      if (v.paused) {
        v.play().catch((error) => { if (error.name !== 'AbortError') onPlaybackFailed?.(); });
      } else {
        v.pause();
      }
    },
    [onPlaybackFailed]
  );

  const readRingFraction = (event) => {
    const rect = event.currentTarget.ownerSVGElement.getBoundingClientRect();
    const angle = Math.atan2(event.clientY - rect.top - rect.height / 2, event.clientX - rect.left - rect.width / 2);
    return (angle / (2 * Math.PI) + 1.25) % 1;
  };
  const seek = (value) => {
    const video = videoRef.current;
    if (!video || !duration) return;
    video.currentTime = Math.min(value * duration, Math.max(0, duration - 0.001));
    setProgress(video.currentTime / duration);
    syncRingDash(video.currentTime / duration);
  };
  const moveScrub = (event) => {
    const drag = scrub.current;
    if (drag?.id !== event.pointerId) return;
    const fraction = readRingFraction(event);
    const delta = (fraction - drag.fraction + 1.5) % 1 - 0.5;
    drag.fraction = fraction;
    drag.value = Math.max(0, Math.min(1, drag.value + delta));
    syncRingDash(drag.value);
  };
  const finishScrub = (event, commit) => {
    if (scrub.current?.id !== event.pointerId) return;
    const value = scrub.current.value;
    scrub.current = null;
    setSeeking(false);
    const video = videoRef.current;
    if (!video || !duration) return;
    if (commit) {
      seek(value);
    } else {
      const current = video.currentTime / duration;
      setProgress(current);
      syncRingDash(current);
    }
  };

  return (
    <div
      className={`media-video-note-shell${expanded ? ' media-video-note-shell--expanded' : ''}`}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !expanded) return;
        event.stopPropagation();
        collapse();
        playButtonRef.current?.focus();
      }}
    >
      {expanded && <svg
        className={`media-video-note__ring${playing ? '' : ' media-video-note__ring--paused'}${seeking ? ' media-video-note__ring--seeking' : ''}`}
        aria-hidden
      >
        <circle
          className="media-video-note__ring-track"
          cx="50%"
          cy="50%"
          fill="none"
        />
        <circle
          ref={ringProgressRef}
          className="media-video-note__ring-progress"
          cx="50%"
          cy="50%"
          fill="none"
          pathLength="100"
          strokeDasharray="100"
          strokeDashoffset="100"
        />
        <g ref={ringHandleRef} className="media-video-note__ring-handle">
          <circle cx="50%" />
        </g>
        {duration > 0 && <circle
          className="media-video-note__ring-target"
          cx="50%" cy="50%" fill="none"
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary) return;
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.setPointerCapture(event.pointerId);
            const fraction = readRingFraction(event);
            scrub.current = { id: event.pointerId, fraction, value: fraction };
            setSeeking(true);
            syncRingDash(fraction);
          }}
          onPointerMove={moveScrub}
          onPointerUp={(event) => {
            moveScrub(event);
            finishScrub(event, true);
          }}
          onPointerCancel={(event) => finishScrub(event, false)}
          onLostPointerCapture={(event) => finishScrub(event, false)}
          onClick={(event) => event.stopPropagation()}
        />}
      </svg>}
      <button
        ref={playButtonRef}
        type="button"
        className="media-video-note"
        onClick={handleClick}
        aria-label={
        ended
          ? 'Нажмите — посмотреть снова'
          : playing
            ? 'Нажмите — пауза'
            : 'Нажмите — воспроизвести со звуком'
      }
      >
        <video
          ref={videoRef}
          className="media-video-note__video"
          src={src}
          poster={poster || undefined}
          playsInline
          preload="metadata"
          onDurationChange={(event) => {
            const seconds = event.currentTarget.duration;
            setDuration(Number.isFinite(seconds) ? seconds : 0);
          }}
          onLoadedData={markReady}
          onCanPlay={markReady}
          onTimeUpdate={handleTimeUpdate}
          onSeeked={handleTimeUpdate}
          onPlay={() => {
            const video = videoRef.current;
            if (!video || video.paused) return;
            if (activeVideoNote?.video !== video) activeVideoNote?.collapse();
            activeVideoNote = { video, collapse };
            setExpanded(true);
            playingRef.current = true;
            setPlaying(true);
            setEnded(false);
          }}
          onPause={() => {
            playingRef.current = false;
            setPlaying(false);
            const v = videoRef.current;
            if (v?.duration && Number.isFinite(v.duration) && v.duration > 0) {
              setProgress(Math.min(1, v.currentTime / v.duration));
            }
          }}
          onEnded={() => {
            if (activeVideoNote?.video === videoRef.current) activeVideoNote = null;
            playingRef.current = false;
            setEnded(true);
            setExpanded(false);
            setPlaying(false);
            setProgress(1);
          }}
          onError={() => {
            setLoading(false);
            onPlaybackFailed?.();
          }}
        />
        {showSkeleton && (
          <div className="media-skeleton media-skeleton-video media-video-note__skeleton">
            <div className="skeleton-shimmer" />
            <div className="skeleton-icon"><VideocamIcon sx={{ fontSize: 40 }} /></div>
          </div>
        )}
        {!showSkeleton && !expanded && (
          <div className="media-video-note__badge" aria-hidden>
          <PlayArrowIcon fontSize="inherit" />
          </div>
        )}
      </button>
      {duration > 0 && (
        <span className="media-video-note__time" ref={timeRef}>
          {formatVideoNoteTime(expanded ? duration * (1 - progress) : duration)}
        </span>
      )}
      {expanded && duration > 0 && (
        <input className="media-video-note__seek" type="range" min="0" max={duration} step="0.1"
          aria-label="Перемотка видеосообщения" defaultValue={progress * duration}
          onClick={(event) => event.stopPropagation()}
          onFocus={(event) => { event.currentTarget.value = videoRef.current?.currentTime ?? 0; }}
          onChange={(event) => seek(event.currentTarget.valueAsNumber / duration)}
        />
      )}
    </div>
  );
}

const MediaFile = ({ mediaFile }) => {
  const [error, setError] = useState(null);
  const [showPreview, setShowPreview] = useState(false);
  const [imageLoading, setImageLoading] = useState(true);
  const [videoLoading, setVideoLoading] = useState(true);
  const [videoError, setVideoError] = useState(false);

  const handleVideoLoad = useCallback(() => {
    setVideoLoading(false);
  }, []);

  const handleVideoError = useCallback(() => {
    setVideoLoading(false);
    setVideoError(true);
  }, []);

  useEffect(() => {
    if (mediaFile?.contentType?.startsWith('video/')) {
      setVideoError(false);
      setVideoLoading(true);
    }
  }, [mediaFile?.filePath, mediaFile?.isVideoNote]);

  useEffect(() => {
    if (!mediaFile?.contentType?.startsWith('video/') || !videoLoading) {
      return undefined;
    }

    const timeoutId = window.setTimeout(() => {
      setVideoLoading(false);
    }, 8000);

    return () => window.clearTimeout(timeoutId);
  }, [mediaFile?.filePath, mediaFile?.contentType, videoLoading]);

  const handleDownload = async (e, url, fileName) => {
    e.preventDefault();
    e.stopPropagation();

    try {
      await downloadMediaFile(url, fileName);
    } catch (downloadError) {
      console.error('❌ MediaFile - ошибка скачивания файла:', downloadError);
      setError('Ошибка скачивания файла');
    }
  };

  const renderMediaContent = () => {
    const ct = mediaFile?.contentType || '';
    if (!ct) {
      return <div className="media-error">Неизвестный тип файла</div>;
    }
    if (ct.startsWith('image/')) {
      const imageUrl = buildMediaUrl(mediaFile.filePath);
      
      
      return (
        <div className="media-image-container">
          {imageLoading && (
            <div className="media-skeleton">
              <div className="skeleton-shimmer"></div>
              <div className="skeleton-icon"><ImageIcon sx={{ fontSize: 40 }} /></div>
            </div>
          )}
          <img
            src={imageUrl}
            alt={mediaFile.originalFileName}
            className={`media-image ${imageLoading ? 'media-loading' : ''}`}
            onClick={() => !imageLoading && setShowPreview(true)}
            onLoad={() => {
              console.log('✅ MediaFile - изображение загружено:', imageUrl);
              setImageLoading(false);
            }}
            onError={(e) => {
              console.error('❌ MediaFile - ошибка загрузки изображения:', imageUrl, e);
              setImageLoading(false);
              setError('Ошибка загрузки изображения');
            }}
            loading="lazy"
          />
        </div>
      );
    }

    if (ct.startsWith('video/')) {
      const videoUrl = buildMediaUrl(mediaFile.filePath);
      const isVideoNote = !!mediaFile.isVideoNote;

      if (isVideoNote && !videoError) {
        return (
          <VideoNoteCircle
            key={videoUrl}
            src={videoUrl}
            poster={buildMediaUrl(mediaFile.thumbnailPath)}
            onPlaybackFailed={() => {
              setVideoLoading(false);
              setVideoError(true);
            }}
          />
        );
      }

      // Если ошибка воспроизведения — fallback с кнопкой скачивания
      if (videoError) {
        return (
          <div className="media-video-container">
            <div className="media-video-error">
              <div className="media-video-error__icon">
                <VideocamIcon sx={{ fontSize: 48 }} />
              </div>
              <p className="media-video-error__title">
                Видео не может быть воспроизведено в браузере
              </p>
              <p className="media-video-error__hint">
                Возможно, используется неподдерживаемый формат (HEVC/H.265)
              </p>
              <a
                href={videoUrl}
                download={mediaFile.originalFileName || 'video.mp4'}
                className="media-video-error__download"
                onClick={(e) => handleDownload(e, videoUrl, mediaFile.originalFileName || 'video.mp4')}
              >
                <DownloadIcon sx={{ fontSize: 18 }} />
                Скачать видео
              </a>
            </div>
          </div>
        );
      }

      return (
        <div className="media-video-container media-video-container--player">
          {videoLoading && (
            <div className="media-skeleton media-skeleton-video">
              <div className="skeleton-shimmer" />
              <div className="skeleton-icon"><VideocamIcon sx={{ fontSize: 40 }} /></div>
            </div>
          )}
          <VideoPlayer
            src={videoUrl}
            hlsSrc={
              mediaFile.streamingManifestPath
                ? buildMediaUrl(mediaFile.streamingManifestPath)
                : null
            }
            knownDuration={
              readMediaFileDuration(mediaFile) ||
              readCachedAudioDuration(mediaFile.filePath)
            }
            onLoad={handleVideoLoad}
            onError={handleVideoError}
            className={videoLoading ? 'media-loading' : ''}
          />
        </div>
      );
    }

    if (ct.startsWith('audio/')) {
      return <AudioMessage mediaFile={mediaFile} />;
    }

    // Для документов, архивов и других файлов — карточка-ссылка в стиле Discord
    const fileUrl = buildMediaUrl(mediaFile.filePath);
    const displayName =
      mediaFile.originalFileName ||
      mediaFile.fileName ||
      (typeof mediaFile.filePath === 'string' ? mediaFile.filePath.split('/').pop() : '') ||
      'download';
    const isArchive = /\.(zip|rar|7z|tar|gz)$/i.test(displayName);
    const FileIcon = isArchive ? FolderZipIcon : InsertDriveFileIcon;
    return (
      <a
        href={fileUrl}
        download={displayName}
        className="media-file-card"
        onClick={(e) => handleDownload(e, fileUrl, displayName)}
      >
        <div className="media-file-card__icon">
          <FileIcon sx={{ fontSize: 40 }} />
        </div>
        <div className="media-file-card__info">
          <span className="media-file-card__name" title={displayName}>{displayName}</span>
          <span className="media-file-card__size">{formatFileSize(mediaFile.fileSize)}</span>
        </div>
      </a>
    );
  };

  const formatFileSize = (bytes) => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  return (
    <>
      <div className="media-file">
        {error && (
          <div className="media-error">
            {error}
          </div>
        )}
        
        <div className="media-content">
          {renderMediaContent()}
        </div>
      </div>
      
      {/* Компонент предварительного просмотра */}
      {(mediaFile?.contentType || '').startsWith('image/') && (
        <ImagePreview
          mediaFile={mediaFile}
          isOpen={showPreview}
          onClose={() => setShowPreview(false)}
        />
      )}
    </>
  );
};

export default MediaFile;
