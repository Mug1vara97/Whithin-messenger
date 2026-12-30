import { useCallback, useEffect, useRef, useState } from 'react';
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
          src={imageSrc(url, 142)}
          alt=""
          referrerPolicy="no-referrer"
          draggable={false}
          onError={(event) => retryDirect(event, url) || setBroken(true)}
        />
      ) : (
        <Icon name="note" className="mini__cover-icon" />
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
  const resizing = useRef(false);
  const panel = useRef(null);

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
  const changeLayout = useCallback(async (target) => {
    if (resizing.current || expanded === target) return;
    resizing.current = true;
    try {
      if (target) {
        await invoke('mini_player_set_expanded', { expanded: true });
        const focused = document.hasFocus();
        setExpanded(focused);
        if (!focused) {
          await invoke('mini_player_set_expanded', { expanded: false });
        }
      } else {
        setExpanded(false);
        // Let React commit the compact state before looking up its CSS transitions.
        if (document.visibilityState === 'visible') {
          let timeout;
          try {
            await Promise.race([
              new Promise((resolve) => { timeout = setTimeout(resolve, 300); }),
              (async () => {
                await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                const transitions = panel.current?.getAnimations({ subtree: true }) ?? [];
                await Promise.allSettled(transitions
                  .filter((animation) => animation instanceof CSSTransition)
                  .map((animation) => animation.finished));
              })(),
            ]);
          } finally {
            clearTimeout(timeout);
          }
        }
        await invoke('mini_player_set_expanded', { expanded: false });
      }
    } finally {
      resizing.current = false;
    }
  }, [expanded]);

  useEffect(() => {
    if (!expanded) return;
    const collapse = () => changeLayout(false).catch(console.error);
    const onVisibilityChange = () => {
      if (document.hidden) collapse();
    };
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      collapse();
    };
    window.addEventListener('blur', collapse);
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('visibilitychange', onVisibilityChange);
    if (!document.hasFocus()) collapse();
    return () => {
      window.removeEventListener('blur', collapse);
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [expanded, changeLayout]);

  const metadata = (
    <span className="mini__meta">
      <strong title={track?.title}>{track?.title || 'Музыка Whithin'}</strong>
      <span title={now?.error || track?.artist}>
        {now?.error || (now?.buffering ? 'Загрузка…' : track?.artist) || 'Ничего не играет'}
      </span>
    </span>
  );

  return (
    <main ref={panel} className={expanded ? 'mini mini--open' : 'mini'}>
      <Cover key={track?.thumbnailUrl} url={track?.thumbnailUrl} />
      <header className="mini__header">
        {metadata}
        {expanded ? (
          <Button
            icon={now?.saved ? 'check' : 'plus'}
            label={now?.saved ? 'Убрать из «Моей музыки»' : 'Добавить в «Мою музыку»'}
            pressed={Boolean(now?.saved)}
            disabled={!track}
            onClick={() => send('toggleSaved')}
          />
        ) : (
          <span className={now?.playing ? 'mini__signal mini__signal--playing' : 'mini__signal'} aria-hidden="true">
            <i /><i /><i /><i />
          </span>
        )}
      </header>
      <div className="mini__body" inert={!expanded}>
        <div className="mini__progress">
          <Slider key={track?.videoId} value={position} max={duration} step="any" onCommit={seek} label="Перемотка" />
          <div className="mini__times">
            <span>{formatTime(position)}</span>
            <span>{duration ? `−${formatTime(Math.max(0, duration - position))}` : '—'}</span>
          </div>
        </div>

        <div className="mini__controls">
          <div className="mini__transport">
            <Button icon="shuffle" label="Перемешать" pressed={Boolean(now?.shuffle)} disabled={!track} onClick={() => send('toggleShuffle')} />
            <Button icon="prev" label="Предыдущий трек" disabled={!track} onClick={() => send('previous')} />
            <Button
              primary
              icon={now?.playing ? 'pause' : 'play'}
              label={track ? (now.playing ? 'Пауза' : 'Воспроизвести') : 'Открыть музыку'}
              onClick={track ? () => send('togglePlay') : openFull}
            />
            <Button icon="next" label="Следующий трек" disabled={!track} onClick={() => send('next')} />
            <Button
              icon="repeat"
              label={now?.repeat === 'one' ? 'Повтор одного трека' : now?.repeat === 'all' ? 'Повтор очереди' : 'Повтор выключен'}
              pressed={Boolean(now?.repeat && now.repeat !== 'off')}
              disabled={!track}
              onClick={() => send('cycleRepeat')}
            />
          </div>
          <div className="mini__volume">
            <Button icon={volume > 0 ? 'volume' : 'mute'} label={volume > 0 ? 'Выключить звук' : 'Включить звук'} disabled={!now} onClick={() => send('toggleMute')} />
            <Slider value={volume} max={now ? 1 : 0} step={0.01} onCommit={setVolume} label="Громкость" />
          </div>
          <Button icon="pip" label="Открыть полный плеер" onClick={openFull} />
        </div>
      </div>
      <button
        type="button"
        className="mini__toggle"
        inert={expanded}
        aria-expanded={expanded}
        aria-label={`Развернуть мини-плеер: ${track?.title || 'Музыка Whithin'}`}
        onClick={() => changeLayout(true).catch(console.error)}
      />
    </main>
  );
}
