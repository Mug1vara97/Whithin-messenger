import React from 'react';
import { useCallStore } from '../lib/stores/callStore';
import useElapsedTime from '../lib/hooks/useElapsedTime';

export default function VoiceDuration({ channelId }) {
  const start = useCallStore(state => state.isInCall && channelId != null &&
    String(state.currentRoomId) === String(channelId) ? state.currentCall?.joinedAt : null);
  const elapsed = useElapsedTime(start);
  if (!elapsed) return null;
  return <span role="timer" title="Время в голосовом канале"
    style={{ fontVariantNumeric: 'tabular-nums', fontSize: 12, color: 'var(--text-muted, #aaa)', flexShrink: 0, marginInline: 6 }}>
    {elapsed}
  </span>;
}
