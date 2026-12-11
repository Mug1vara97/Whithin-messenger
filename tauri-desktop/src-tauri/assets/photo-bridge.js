// The desktop shell also hosts older web clients. Read the original from the
// preview portal, since album cells may only have a thumbnail URL.
(() => {
  if (window !== window.top) return;
  const selector = '.media-image, .message-media-album__cell img, .chat-info-photo-tile__image, .feed-panel__media-item img';
  let source;
  document.addEventListener('click', event => {
    const cell = event.target.closest('.message-media-album__cell, .chat-info-photo-tile, .feed-panel__media-item');
    source = cell?.querySelector('img') || event.target.closest(selector);
  }, true);

  async function open(overlay) {
    const original = overlay.querySelector('.image-preview-image');
    const invoke = window.__TAURI__?.core?.invoke;
    if (!original?.src || !invoke) return;
    const selected = {url: original.src, name: overlay.querySelector('.image-preview-filename')?.textContent.trim() || 'Фото'};
    const group = source?.closest('.chat-info-photo-grid, .messages, .feed-panel__media-grid')
      || source?.closest('.message-media-album');
    const nodes = group ? [...group.querySelectorAll(selector)].filter(img =>
      !img.closest('.message-media-album__cell')?.querySelector('.message-media-album__play')) : [];
    const pos = nodes.indexOf(source);
    const start = Math.max(0, pos - 250);
    const photos = pos < 0 ? [selected] : nodes.slice(start, pos + 251).flatMap(img => {
      if (img === source) return [selected];
      const path = img.dataset.photoOriginal || img.src;
      if (!path || !URL.canParse(path, location.href)) return [];
      const url = new URL(path, location.href);
      if (url.protocol !== 'https:' && !['localhost','127.0.0.1'].includes(url.hostname)) return [];
      return [{url: url.href, name: img.alt || 'Фото'}];
    });
    const index = photos.indexOf(selected);
    overlay.style.visibility = 'hidden';
    try {
      await invoke('open_photo_viewer', {photos, index});
      if (overlay.isConnected) overlay.querySelector('.image-preview-backdrop')?.click();
    } catch (error) {
      console.warn('Whithin photo viewer:', error);
    } finally {
      overlay.style.removeProperty('visibility');
    }
  }

  function watch() {
    // React portals are direct children of body. Avoid observing chat mutations.
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node.isConnected && node.matches?.('.image-preview-overlay')) open(node);
      }
    }).observe(document.body, {childList:true});
  }
  if (document.body) watch();
  else document.addEventListener('DOMContentLoaded', watch, {once:true});
})();
