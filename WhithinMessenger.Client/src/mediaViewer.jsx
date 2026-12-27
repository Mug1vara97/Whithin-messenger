import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import CloseIcon from '@mui/icons-material/Close';
import { resolveViewerMediaUrl } from './shared/lib/utils/mediaViewerWindow';
import { downloadMediaFile } from './shared/lib/utils/urlHelpers';
import photoViewer from './shared/ui/molecules/ImagePreview/photoViewer.html?raw';
import VideoPlayer from './shared/ui/molecules/MediaFile/VideoPlayer';
import './shared/ui/molecules/MediaFile/VideoPreview.css';

function readSelection(hash) {
  try {
    const data = JSON.parse(decodeURIComponent(hash.slice(1)));
    if (data.kind === 'video') {
      const src = resolveViewerMediaUrl(data.src);
      if (!src) return null;
      return {
        kind: data.kind,
        src,
        hlsSrc: resolveViewerMediaUrl(data.hlsSrc),
        title: typeof data.title === 'string' ? data.title : 'Видео',
        duration: Number.isFinite(data.duration) ? data.duration : 0,
      };
    }
    if (data.kind === 'photos' && Array.isArray(data.photos) && data.photos.length <= 501) {
      if (!Number.isInteger(data.index) || data.index < 0 || data.index >= data.photos.length) return null;
      const photos = data.photos.map(photo => ({
        url: resolveViewerMediaUrl(photo?.url),
        name: typeof photo?.name === 'string' ? photo.name : 'Фото',
        preview: resolveViewerMediaUrl(photo?.preview),
      }));
      if (photos.some(photo => !photo.url)) return null;
      return { kind: data.kind, photos, index: data.index };
    }
  } catch {
    // A viewer reached directly or with an invalid selection can still be closed.
  }
  return null;
}

function closeViewer() {
  const nativeWindow = window.__TAURI__?.window?.getCurrentWindow();
  if (nativeWindow) {
    nativeWindow.close().catch(() => window.close());
  } else {
    window.close();
  }
}

async function savePhoto(photo) {
  if (new URL(photo.url).origin === window.location.origin) {
    await downloadMediaFile(photo.url, photo.name);
    return;
  }
  const response = await fetch(photo.url, { credentials: 'omit' });
  if (!response.ok) throw new Error('Photo download failed');
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = photo.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Photos({ selection }) {
  const frame = useRef(null);
  useEffect(() => {
    const receive = async ({ source, origin, data }) => {
      if (origin !== window.location.origin || source !== frame.current?.contentWindow) return;
      if (data?.type === 'whithin-photo-close') closeViewer();
      if (data?.type !== 'whithin-photo-download' || !Number.isInteger(data.index)) return;
      const photo = selection.photos[data.index];
      if (!photo) return;
      let error = false;
      try {
        await savePhoto(photo);
      } catch {
        error = true;
      }
      source.postMessage({ type: 'whithin-photo-download-result', error }, origin);
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [selection]);

  return (
    <iframe ref={frame} className="media-viewer__photos" srcDoc={photoViewer} title="Фотографии"
      onLoad={() => {
        frame.current?.contentWindow?.postMessage({ type: 'whithin-photo-open', ...selection }, window.location.origin);
        frame.current?.focus();
      }} />
  );
}

function Video({ selection }) {
  const [failed, setFailed] = useState(false);
  return (
    <main className="video-preview" aria-label={selection?.title || 'Просмотр медиа'}>
      <button type="button" className="video-preview__close" aria-label="Закрыть просмотр" onClick={closeViewer}>
        <CloseIcon />
      </button>
      {!selection || failed ? (
        <div className="video-preview__error" role="status">
          {selection ? 'Не удалось воспроизвести видео' : 'Файл не выбран'}
          {selection && <a href={selection.src} download={selection.title}>Скачать видео</a>}
        </div>
      ) : (
        <VideoPlayer
          className="video-preview__player"
          src={selection.src}
          hlsSrc={selection.hlsSrc}
          knownDuration={selection.duration}
          onError={() => setFailed(true)}
          autoPlay
        />
      )}
    </main>
  );
}

const readHash = () => window.location.hash;

function subscribeToHash(callback) {
  window.addEventListener('hashchange', callback);
  return () => window.removeEventListener('hashchange', callback);
}

function MediaViewer() {
  const hash = useSyncExternalStore(subscribeToHash, readHash);
  useEffect(() => {
    const onEscape = event => {
      if (event.key === 'Escape' && !document.fullscreenElement) closeViewer();
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, []);

  if (!hash && window.__TAURI__) return null;
  const selection = readSelection(hash);
  return selection?.kind === 'photos'
    ? <Photos key={hash} selection={selection} />
    : <Video key={hash} selection={selection} />;
}

if (!window.__TAURI__) document.documentElement.classList.add('media-viewer--browser');
createRoot(document.getElementById('root')).render(<MediaViewer />);
