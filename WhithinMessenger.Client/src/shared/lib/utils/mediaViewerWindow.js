import { useLayoutEffect, useRef } from 'react';
import appToast from './appToast';

const VIEWER_PATH = '/media-viewer.html';
const MAX_FRAGMENT_LENGTH = 262144;
let viewerErrorToast;

function isUnknownCommand(error, command) {
  return String(error?.message ?? error).trim() === `Command ${command} not found`;
}

function showViewerError(message) {
  if (viewerErrorToast) appToast.dismiss(viewerErrorToast);
  viewerErrorToast = appToast.error(message, { title: 'Просмотр медиа', duration: 9000 });
}

export function resolveViewerMediaUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 8192) return '';
  if (!URL.canParse(value, window.location.href)) return '';
  const url = new URL(value, window.location.href);
  const local = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.username || url.password || (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) return '';
  return url.href;
}

async function openViewer(media) {
  const encode = value => encodeURIComponent(JSON.stringify(value));
  let fragment = encode(media);
  if (fragment.length > MAX_FRAGMENT_LENGTH && media.kind === 'photos') {
    media = { ...media, photos: [media.photos[media.index]], index: 0 };
    fragment = encode(media);
  }

  const invoke = window.__TAURI__?.core?.invoke;
  if (invoke) {
    let failure;
    try {
      await invoke('open_media_viewer', { media: fragment });
      return;
    } catch (error) {
      failure = error;
    }

    if (String(failure?.message ?? failure).trim() === 'current webview is not a WebviewWindow') {
      showViewerError('Просмотрщик этой версии конфликтует с музыкальным плеером. Исправление доступно в Whithin Desktop 0.2.43.');
      return;
    }

    // Whithin 0.2.38 already supports a dedicated photo window.
    if (media.kind === 'photos') {
      try {
        await invoke('open_photo_viewer', { photos: media.photos, index: media.index });
        return;
      } catch (error) {
        if (isUnknownCommand(failure, 'open_media_viewer')) failure = error;
      }
    }
    if (isUnknownCommand(failure, 'open_media_viewer') || isUnknownCommand(failure, 'open_photo_viewer')) {
      showViewerError('Чтобы открыть просмотр в отдельном окне, обновите Whithin Desktop.');
    } else {
      const details = String(failure?.message ?? failure ?? '')
        .replace(/https?:\/\/\S+/gi, '[адрес]')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 220);
      showViewerError(details ? `Окно не открылось. ${details}` : 'Не удалось открыть отдельное окно.');
    }
    return;
  }

  const popup = window.open(VIEWER_PATH + '#' + fragment, '_blank', 'popup,width=1180,height=780');
  if (popup) {
    popup.opener = null;
    popup.focus();
  } else {
    appToast.error('Разрешите всплывающие окна для Whithin и снова откройте файл.');
  }
}

export function useMediaViewerWindow(media, onClose) {
  const request = useRef(null);
  useLayoutEffect(() => {
    if (!media || request.current) return;
    request.current = openViewer(media);
    request.current.catch(error => {
      console.warn('Whithin media viewer:', error);
      appToast.error('Не удалось открыть окно просмотра.');
    });
    onClose?.();
  }, [media, onClose]);
}
