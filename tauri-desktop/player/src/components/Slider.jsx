import { useRef, useState } from 'react';

/** Spotify-like range: fill follows the value, the thumb shows on hover; commits on release. */
export function Slider({ value, max, step = 1, onChange, onCommit, className = '', label }) {
  const [draft, setDraft] = useState(null);
  const latest = useRef(null);
  const shown = Math.max(0, Math.min(max, draft ?? value));
  const pct = max > 0 ? (shown / max) * 100 : 0;

  const commit = () => {
    if (latest.current === null) return;
    const next = latest.current;
    latest.current = null;
    onCommit?.(next);
    setDraft(null);
  };

  return (
    <input
      type="range"
      className={`slider ${className}`}
      min={0}
      max={max || 1}
      step={step}
      disabled={max <= 0}
      value={shown}
      aria-label={label}
      style={{ '--pct': `${pct}%` }}
      onChange={(e) => {
        const next = Number(e.target.value);
        if (onCommit) {
          latest.current = next;
          setDraft(next);
        }
        onChange?.(next);
      }}
      onPointerUp={commit}
      onPointerCancel={commit}
      onKeyUp={commit}
      onBlur={commit}
    />
  );
}
