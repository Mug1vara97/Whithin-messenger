import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarClock, ChevronLeft, X } from 'lucide-react';
import api from '../../../shared/lib/api/apiClient';
import './Schedule.css';

function localFields(date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export default forwardRef(function Schedule({ chat, text, clear }, ref) {
  const dialog = useRef(null);
  const revision = useRef(0);
  const url = '/schedule/' + chat;
  const [rows, setRows] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const when = date + 'T' + time;
  const [list, setList] = useState(false);

  async function refresh() {
    const id = ++revision.current;
    try {
      const { data } = await api.get(url);
      if (revision.current === id) setRows(data);
    } catch {
      if (revision.current === id && dialog.current?.open) setError('Не удалось загрузить очередь.');
    }
  }

  useEffect(() => {
    if (!chat) return;
    void refresh();
    return () => { revision.current++; };
  }, [chat]);

  useEffect(() => {
    const next = rows.find(row => !row.failed);
    if (!next) return;
    const delay = Math.max(5000, Date.parse(next.due) - Date.now() + 3000);
    const timer = setTimeout(refresh, Math.min(2147483647, delay));
    return () => clearTimeout(timer);
  }, [rows, chat]);

  function open(showList = false) {
    if (busy) return;
    setError('');
    const [day, clock] = localFields(new Date(Date.now() + 10 * 60000)).split('T');
    setDate(day);
    setTime(clock);
    setList(showList || !text.trim());
    dialog.current.showModal();
    void refresh();
  }
  useImperativeHandle(ref, () => ({ open }));

  async function submit(event) {
    event.preventDefault();
    event.stopPropagation();
    if (busy || list) return;
    const due = new Date(when);
    if (!(due > Date.now()) || localFields(due) !== when) return setError('Выберите существующее время в будущем.');
    if (!text.trim() || text.length > 4000) return setError('Введите от 1 до 4000 символов.');
    setBusy(true);
    setError('');
    try {
      await api.post(url, { body: text.trim(), due: due.toISOString() });
      if (!dialog.current) return;
      dialog.current.close();
      clear();
      await refresh();
    } catch { setError('Не удалось запланировать отправку. Проверьте время и очередь.'); }
    finally { setBusy(false); }
  }

  async function cancel(id) {
    setBusy(true);
    setError('');
    try { await api.delete(url + '/' + id); }
    catch { setError('Не удалось отменить отправку. Возможно, сообщение уже отправлено.'); }
    finally { await refresh(); setBusy(false); }
  }

  return <>
    {rows.some(row => !row.failed) && (
      <button type="button" className="chat-composer__action-btn schedule-trigger"
        title="Запланированные сообщения" onClick={() => open(true)}>
        <CalendarClock size={19} /><i />
      </button>
    )}
    {createPortal(<dialog ref={dialog} className="schedule-dialog" aria-label="Запланированные сообщения"
      onCancel={event => { if (busy) event.preventDefault(); }}
      onKeyDown={event => event.stopPropagation()}>
      <form onSubmit={submit}>
        <header>
          {list && text.trim() && <button type="button" aria-label="К выбору времени" onClick={() => setList(false)}><ChevronLeft size={18}/></button>}
          <strong>{list ? 'Запланированные сообщения' : 'Время отправки'}</strong>
          <button type="button" disabled={busy} aria-label="Закрыть" onClick={() => dialog.current.close()}><X size={18}/></button>
        </header>
        {list ? <>
          {!rows.length && <p>Очередь пуста. Введите сообщение и нажмите правой кнопкой на стрелку отправки.</p>}
          {rows.map(row => <article key={row.id}>
            <button type="button" disabled={busy} onClick={() => cancel(row.id)}>{row.failed ? 'Удалить' : 'Отменить'}</button>
            <small>{row.failed && 'Не отправлено · '}{new Date(row.due).toLocaleString('ru-RU')}</small>
            <p>{row.body}</p>
          </article>)}
          {text.trim() && <button type="button" className="schedule-primary" disabled={busy} onClick={() => setList(false)}>Выбрать время отправки</button>}
        </> : <>
          <div className="schedule-fields">
            <input aria-label="Дата" required type="date" min={localFields(new Date()).slice(0,10)} value={date}
              onChange={event => setDate(event.target.value)}/>
            <span>в</span>
            <input aria-label="Время" required type="time" value={time}
              onChange={event => setTime(event.target.value)}/>
          </div>
          <small>Местное время · {Intl.DateTimeFormat().resolvedOptions().timeZone}</small>
          <footer>
            <button type="button" disabled={busy} onClick={() => dialog.current.close()}>Отмена</button>
            <button className="schedule-primary" disabled={busy} type="submit">Запланировать</button>
          </footer>
        </>}
        {error && <p role="alert">{error}</p>}
      </form>
    </dialog>, document.body)}
  </>;
});
