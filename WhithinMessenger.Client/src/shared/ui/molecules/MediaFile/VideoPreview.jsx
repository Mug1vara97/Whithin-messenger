import { buildMediaUrl } from '../../../lib/utils/urlHelpers';
import { readCachedAudioDuration, readMediaFileDuration } from '../../../lib/utils/probeAudioDuration';
import { resolveViewerMediaUrl, useMediaViewerWindow } from '../../../lib/utils/mediaViewerWindow';

export default function VideoPreview({ mediaFile, onClose }) {
  const src = resolveViewerMediaUrl(buildMediaUrl(mediaFile.filePath));
  const media = src ? {
    kind: 'video',
    src,
    hlsSrc: resolveViewerMediaUrl(buildMediaUrl(mediaFile.streamingManifestPath)),
    title: (mediaFile.originalFileName || mediaFile.fileName || 'Видео').slice(0, 1024),
    duration: readMediaFileDuration(mediaFile) || readCachedAudioDuration(mediaFile.filePath),
  } : null;
  useMediaViewerWindow(media, onClose);
  return null;
}
