import { useEffect, useRef, useState } from 'react';
import { Slider } from '../src/components/Slider';
import { Icon } from '../src/components/Icon';
import { formatTime } from '../src/lib/format';
import { imageSrc, retryDirect } from '../src/lib/image';
import { invoke, listen } from '../src/lib/tauri';
import { sendMusicAction as send, useRemoteSlider } from '../src/lib/remoteControls';

function Cover({ url }) {
  const [broken, setBroken] = useState(false);
  return (
    <span className="mini__cover">
      {url && !broken ? (
        <img
          src={imageSrc(url, 104)}
          alt=""
          referrerPolicy="no-referrer"
          draggable={false}
          onError={(event) => retryDirect(event, url) || setBroken(true)}
        />
      ) : (
        <Icon name="note" size={18} />
      )}
    </span>
  );
}

function Button({ label, icon, primary, pressed, disabled, onClick }) {
  return (
    <button
      type="button"
      className={primary ? 'mini__button mini__button--play' : 'mini__button'}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      title={label}
      onClick={onClick}
    >
      <Icon name={icon} size={primary ? 22 : 18} />
    </button>
  );
}

export function MiniPlayer() {
  const [now, setNow] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const toggle = useRef(null);
  const resizing = useRef(false);

  useEffect(() => {
    let disposed = false;
    const off = listen('music-now', (snapshot) => {
      if (!disposed) setNow(snapshot);
    });
    off.then(() => {
      if (!disposed) send('sync');
    }).catch(() => {});
    return () => {
      disposed = true;
      off.then((unsubscribe) => unsubscribe()).catch(() => {});
    };
  }, []);

  const track = now?.track;
  const duration = track ? now.duration : 0;
  const [position, seek] = useRemoteSlider(now, 'seek', duration ? Math.min(now.position, duration) : 0, track?.videoId);
  const [volume, setVolume] = useRemoteSlider(now, 'setVolume', now?.volume ?? 0);
  const openFull = () => invoke('mini_player_open_full').catch(() => {});
  const changeLayout = async (target) => {
    if (resizing.current || expanded === target) return;
    resizing.current = true;
    try {
      await invoke('mini_player_set_expanded', { expanded: target });
      setExpanded(target);
      if (!target) toggle.current?.focus();
    } finally {
      resizing.current = false;
    }
  };
  const hide = async () => {
    await changeLayout(false);
    await invoke('mini_player_show', { visible: false });
  };

  return (
    <main className={expanded ? 'mini mini--expanded' : 'mini'} onKeyDown={(event) => {
      if (event.key === 'Escape' && expanded) {
        event.preventDefault();
        changeLayout(false).catch(console.error);
      }
    }}>
      <header className="mini__header">
        <button
          ref={toggle}
          type="button"
          className="mini__toggle"
          aria-expanded={expanded}
          aria-controls={expanded ? 'mini-controls' : undefined}
          aria-label={`${expanded ? 'Свернуть' : 'Развернуть'} мини-плеер: ${track?.title || 'Музыка Whithin'}`}
          onClick={() => changeLayout(!expanded).catch(console.error)}
        >
          <Cover key={track?.thumbnailUrl} url={track?.thumbnailUrl} />
          <span className="mini__meta">
            <strong title={track?.title}>{track?.title || 'Музыка Whithin'}</strong>
            {expanded && <span title={now?.error || track?.artist}>
              {now?.error || (now?.buffering ? 'Загрузка…' : track?.artist) || 'Ничего не играет'}
            </span>}
          </span>
          <span className="mini__chevron" aria-hidden="true" />
        </button>
        {expanded && <>
          <Button icon="pip" label="Открыть полный плеер" onClick={openFull} />
          <Button icon="close" label="Скрыть мини-плеер" onClick={() => hide().catch(console.error)} />
        </>}
      </header>

      {expanded && (
        <div className="mini__body" id="mini-controls">
          <div className="mini__progress">
            <span>{formatTime(position)}</span>
            <Slider key={track?.videoId} value={position} max={duration} step="any" onCommit={seek} label="Перемотка" />
            <span>{duration ? formatTime(duration) : '—'}</span>
          </div>

          <div className="mini__controls">
            <Button
              icon={now?.saved ? 'check' : 'plus'}
              label={now?.saved ? 'Убрать из «Моей музыки»' : 'Добавить в «Мою музыку»'}
              pressed={Boolean(now?.saved)}
              disabled={!track}
              onClick={() => send('toggleSaved')}
            />
            <div className="mini__transport">
              <Button icon="prev" label="Предыдущий трек" disabled={!track} onClick={() => send('previous')} />
              <Button
                primary
                icon={now?.playing ? 'pause' : 'play'}
                label={track ? (now.playing ? 'Пауза' : 'Воспроизвести') : 'Открыть музыку'}
                onClick={track ? () => send('togglePlay') : openFull}
              />
              <Button icon="next" label="Следующий трек" disabled={!track} onClick={() => send('next')} />
            </div>
            <div className="mini__volume">
              <Button icon={volume > 0 ? 'volume' : 'mute'} label={volume > 0 ? 'Выключить звук' : 'Включить звук'} disabled={!now} onClick={() => send('toggleMute')} />
              <Slider value={volume} max={now ? 1 : 0} step={0.01} onCommit={setVolume} label="Громкость" />
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
