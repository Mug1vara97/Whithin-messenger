import React, { useEffect, useRef, useState } from 'react';
import { CasinoOutlined, Close, EditOutlined, GroupOutlined, PlaylistAdd } from '@mui/icons-material';
import { Dialog } from '@mui/material';
import { voiceCallApi } from '../../../entities/voice-call/api/voiceCallApi';
import { appToast } from '../../../shared/lib/utils/appToast';
import './RoomWheel.css';

const COLORS = ['#594ac9', '#2459a0', '#136d67', '#a04d67', '#814bad', '#2c718f'];
const PREVIEW_COLORS = COLORS.slice(0, 4);

function Wheel({ options, spin }) {
  const rotor = useRef(null);
  const colors = options.length > 1 ? options.map((_, i) => COLORS[i % COLORS.length]) : PREVIEW_COLORS;
  const slice = 360 / colors.length;
  const segments = colors.map((color, i) => `${color} ${i * slice}deg ${(i + 1) * slice}deg`);
  const background = `conic-gradient(from ${-slice / 2}deg, ${segments.join(', ')})`;

  useEffect(() => {
    if (!spin) return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const end = 6 * 360 - spin.winnerIndex * (360 / spin.options.length);
    const animation = rotor.current.animate(
      [{ transform: 'rotate(0deg)' }, { transform: `rotate(${end}deg)` }],
      { duration: spin.durationMs, easing: 'cubic-bezier(.14,.72,.21,1)', fill: 'forwards' },
    );
    animation.currentTime = reducedMotion ? spin.durationMs : Math.min(
      spin.durationMs, spin.elapsedMs + performance.now() - spin.receivedAt,
    );
    return () => animation.cancel();
  }, [spin]);

  return (
    <div className="room-wheel-figure" aria-hidden="true">
      <div className="room-wheel-pointer" />
      <div className="room-wheel-rim">
        <div ref={rotor} className="room-wheel-rotor" style={{ background }}>
          {options.length > 1 && options.map((label, index) => (
            <span key={index} className="room-wheel-spoke" style={{ transform: `rotate(${index * slice}deg)` }}>
              <span className="room-wheel-slice-label">{options.length > 20 ? index + 1 : label}</span>
            </span>
          ))}
        </div>
      </div>
      <span className="room-wheel-hub"><CasinoOutlined /></span>
    </div>
  );
}

export default function RoomWheel({ channelId, participants, userId, userName }) {
  const socket = voiceCallApi.socket;
  const [open, setOpen] = useState(false);
  const [playOpen, setPlayOpen] = useState(false);
  const [draft, setDraft] = useState(null);
  const [mode, setMode] = useState('participants');
  const [excludedUserIds, setExcludedUserIds] = useState([]);
  const [customText, setCustomText] = useState('');
  const [spin, setSpin] = useState(null);
  const [spinning, setSpinning] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const playOpenRef = useRef(false);
  const displayedResult = !spinning && spin ? spin.options[spin.winnerIndex] : null;
  const participantOptions = new Map(participants.map(peer => [String(peer.userId || peer.id), peer.name]));
  participantOptions.set(String(userId), userName);
  const participantNames = [...participantOptions].filter(([id, name]) => name && !excludedUserIds.includes(id)).map(([, name]) => name);
  const customOptions = customText.split(/\r?\n/).map(line => line.trim().slice(0, 60)).filter(Boolean);
  const draftOptions = mode === 'participants' ? participantNames : customOptions;

  useEffect(() => {
    if (!socket) return;
    let active = true;
    let timer;
    let lastId;
    const receive = (next) => {
      if (!active || !next || String(next.roomId) !== String(channelId) || next.id === lastId) return;
      lastId = next.id;
      clearTimeout(timer);
      setSpin({ ...next, receivedAt: performance.now() });
      setError('');
      const remaining = Math.max(0, next.durationMs - next.elapsedMs);
      setSpinning(remaining > 0);
      if (remaining > 0) {
        setOpen(false);
        changePlayOpen(true);
        timer = setTimeout(() => {
          setSpinning(false);
          if (!playOpenRef.current) {
            appToast.success(next.options[next.winnerIndex], { title: 'Выбор колеса' });
          }
        }, remaining);
      }
    };
    const sync = () => {
      if (!socket.connected) return;
      socket.timeout(5000).emit('roomWheel', { action: 'sync', roomId: channelId },
        (timeout, response) => { if (!timeout) receive(response?.spin); });
    };
    socket.on('roomWheelSpin', receive);
    socket.on('connect', sync);
    sync();
    return () => {
      active = false;
      clearTimeout(timer);
      socket.off('roomWheelSpin', receive);
      socket.off('connect', sync);
    };
  }, [socket, channelId]);

  function changePlayOpen(next) {
    playOpenRef.current = next;
    setPlayOpen(next);
  }

  function prepareWheel(event) {
    event.preventDefault();
    if (pending || spinning || draftOptions.length < 2) return;
    if (!socket?.connected) {
      setError('Голосовой канал переподключается. Попробуйте ещё раз.');
      return;
    }
    setPending(true);
    setError('');
    const request = mode === 'participants' ? { excludedUserIds } : { options: customOptions };
    socket.timeout(5000).emit('roomWheel', { action: 'prepare', roomId: channelId, mode, ...request },
      (timeout, response) => {
        setPending(false);
        if (timeout || !response?.draft) {
          setError(response?.error || 'Сервер колеса не ответил');
          return;
        }
        setDraft(response.draft);
        setSpin(null);
        setOpen(false);
        changePlayOpen(true);
      });
  }

  function startWheel() {
    if (pending || spinning || !draft) return;
    if (!socket?.connected) {
      setError('Голосовой канал переподключается. Попробуйте ещё раз.');
      return;
    }
    setPending(true);
    setError('');
    socket.timeout(5000).emit('roomWheel', { action: 'spin', roomId: channelId, draftId: draft.id },
      (timeout, response) => {
        setPending(false);
        if (timeout || response?.error) setError(response?.error || 'Сервер колеса не ответил');
      });
  }

  function selectMode(next) {
    setMode(next);
    setSpin(null);
    setError('');
  }

  function toggleParticipant(id) {
    setExcludedUserIds(ids => ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id]);
    setSpin(null);
    setError('');
  }

  return (
    <>
      <button type="button" className={`member-list-toggle${spinning ? ' active' : ''}`}
        title={displayedResult ? `Колесо выбора · ${displayedResult}` : 'Колесо выбора'}
        aria-label="Колесо выбора" onClick={() => draft || spin ? changePlayOpen(true) : setOpen(true)}>
        <CasinoOutlined fontSize="small" />
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} maxWidth={false} aria-labelledby="room-wheel-title"
        slotProps={{ paper: { className: 'room-wheel-paper' } }}>
        <form className="room-wheel" onSubmit={prepareWheel}>
          <header className="room-wheel-header">
            <h2 id="room-wheel-title">Колесо выбора</h2>
            <button type="button" className="room-wheel-close" aria-label="Закрыть" onClick={() => setOpen(false)}><Close /></button>
          </header>
          <div className="room-wheel-content">
            <div className="room-wheel-stage">
              <Wheel options={draftOptions.slice(0, 32)} />
            </div>
            <div className="room-wheel-config">
              <div className="room-wheel-modes" role="group" aria-label="Варианты для колеса">
                <button type="button" disabled={spinning || pending} aria-pressed={mode === 'participants'} onClick={() => selectMode('participants')}>
                  <GroupOutlined fontSize="small" /> Участники
                </button>
                <button type="button" disabled={spinning || pending} aria-pressed={mode === 'custom'} onClick={() => selectMode('custom')}>
                  <PlaylistAdd fontSize="small" /> Свой список
                </button>
              </div>
              {mode === 'participants' ? (
                <ul className="room-wheel-people" aria-label="Участники канала">
                  {[...participantOptions].map(([id, name]) => name && (
                    <li key={id}><button type="button" disabled={spinning || pending}
                      aria-pressed={!excludedUserIds.includes(id)} title={name} onClick={() => toggleParticipant(id)}>
                      {name}
                    </button></li>
                  ))}
                </ul>
              ) : (
                <label className="room-wheel-input">Каждый вариант с новой строки
                  <textarea rows={7} maxLength={1983} value={customText} placeholder={'Кино\nИгра\nМузыка'}
                    disabled={spinning || pending}
                    onChange={event => { setCustomText(event.target.value); setSpin(null); setError(''); }} />
                </label>
              )}
              {error && <small className="room-wheel-error" role="alert">{error}</small>}
              {!error && (draftOptions.length < 2 || (mode === 'custom' && customOptions.length > 32)) && (
                <small className="room-wheel-hint">{draftOptions.length < 2 ? 'Нужно хотя бы два варианта' : 'Можно добавить до 32 вариантов'}</small>
              )}
              <button type="submit" className="room-wheel-launch"
                disabled={spinning || pending || draftOptions.length < 2 || (mode === 'custom' && customOptions.length > 32)}>
                Готово
              </button>
            </div>
          </div>
        </form>
      </Dialog>
      {playOpen && (draft || spin) && (
        <section className="room-wheel room-wheel-play" aria-label="Прокрутка колеса">
          <header className="room-wheel-header">
            <h2>Колесо выбора</h2>
            <div className="room-wheel-play-actions">
              <button type="button" className="room-wheel-close" aria-label="Настроить колесо"
                disabled={spinning || pending} onClick={() => { changePlayOpen(false); setOpen(true); }}><EditOutlined fontSize="small" /></button>
              <button type="button" className="room-wheel-close" aria-label="Скрыть колесо" onClick={() => changePlayOpen(false)}><Close /></button>
            </div>
          </header>
          <div className="room-wheel-stage">
            {draft && (!spin || spin.draftId === draft.id) ? (
              <button type="button" className="room-wheel-start" aria-label="Крутить колесо"
                disabled={pending || spinning} onClick={startWheel}>
                <Wheel options={spin?.options ?? draft.options} spin={spin} />
              </button>
            ) : <Wheel options={spin.options} spin={spin} />}
            <output className="room-wheel-result" aria-live="polite">
              {spinning ? 'Колесо крутится…' : displayedResult
                ? <><small>Выпало</small><strong>{displayedResult}</strong></>
                : 'Нажмите на колесо, чтобы запустить'}
            </output>
            {error && !open && <small className="room-wheel-error" role="alert">{error}</small>}
          </div>
        </section>
      )}
    </>
  );
}
