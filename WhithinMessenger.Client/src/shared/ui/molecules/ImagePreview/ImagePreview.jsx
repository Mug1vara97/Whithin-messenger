import React from 'react';
import { buildMediaUrl } from '../../../lib/utils/urlHelpers';
import { resolveViewerMediaUrl, useMediaViewerWindow } from '../../../lib/utils/mediaViewerWindow';

const PHOTO_SELECTOR = '.media-image, .message-media-album__cell img, .chat-info-photo-tile__image, .feed-panel__media-item img';
const GALLERY_SELECTOR = '.chat-info-photo-grid, .messages, .feed-panel__media-grid';
const MAX_NEIGHBORS = 250;

function createGallery(file) {
  const url = resolveViewerMediaUrl(buildMediaUrl(file.filePath));
  if (!url) return null;
  const selected = {
    url,
    name: (file.originalFileName || file.fileName || new URL(url).pathname.split('/').pop() || 'Фото').slice(0, 1024),
  };
  const photosOnPage = Array.from(document.querySelectorAll(PHOTO_SELECTOR));
  const photoUrl = image => {
    const raw = image.dataset.photoOriginal || image.src;
    return resolveViewerMediaUrl(raw);
  };
  const focused = document.activeElement?.querySelector(PHOTO_SELECTOR);
  const source = focused && photoUrl(focused) === url
    ? focused
    : photosOnPage.find(image => photoUrl(image) === url);
  const preview = resolveViewerMediaUrl(source?.currentSrc || source?.src || buildMediaUrl(file.thumbnailPath));
  if (preview && preview !== url) selected.preview = preview;
  const group = source?.closest(GALLERY_SELECTOR) || source?.closest('.message-media-album');
  if (!group) return { photos: [selected], index: 0 };

  const images = Array.from(group.querySelectorAll(PHOTO_SELECTOR));
  const current = images.indexOf(source);
  const photos = images.slice(Math.max(0, current - MAX_NEIGHBORS), current + MAX_NEIGHBORS + 1)
    .flatMap(image => {
      if (image === source) return [selected];
      if (image.closest('.message-media-album__cell')?.querySelector('.message-media-album__play')) return [];
      const url = photoUrl(image);
      if (!url) return [];
      const preview = resolveViewerMediaUrl(image.currentSrc || image.src);
      return [{ url, name: (image.alt || 'Фото').slice(0, 1024), preview: preview !== url ? preview : undefined }];
    });
  return { photos, index: photos.indexOf(selected) };
}

function PhotoSession({ mediaFile, onClose }) {
  const gallery = createGallery(mediaFile);
  useMediaViewerWindow(gallery && { kind: 'photos', ...gallery }, onClose);
  return null;
}

export default function ImagePreview({ mediaFile, isOpen, onClose }) {
  if (!isOpen || !mediaFile?.filePath) return null;
  return <PhotoSession key={mediaFile.filePath} mediaFile={mediaFile} onClose={onClose} />;
}
