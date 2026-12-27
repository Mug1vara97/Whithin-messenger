import { useState, useEffect, useRef, useCallback } from 'react';
import { Button, Dialog, DialogContent, DialogTitle, Popover } from '@mui/material';
import EmojiPicker from './molecules/EmojiPicker/EmojiPicker';
import AddReactionOutlined from '@mui/icons-material/AddReactionOutlined';
import api from '../lib/api/apiClient';
import './Together.css';

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const devices = '/together/sessions';
export function Devices() {
  const [confirm,setConfirm] = useState(null);
  const [rows, setRows] = useState(null);
  const [error,setError] = useState(false);
  async function load() {
    try { setRows((await api.get(devices)).data); setError(false); }
    catch { setError(true); }
  }
  useEffect(() => { load(); }, []);
  async function revoke(id) {
    setConfirm(null);
    try { await api.delete(devices+'/'+id); await load(); }
    catch { setError(true); }
  }
  return <div style={{padding:14}}>
    <Dialog open={!!confirm} onClose={()=>setConfirm(null)}>
      <DialogTitle>Завершить сеанс на {confirm?.label}?</DialogTitle>
      <DialogContent><Button onClick={()=>setConfirm(null)}>Отмена</Button>
        <Button color="error" onClick={()=>revoke(confirm.id)}>Завершить</Button></DialogContent>
    </Dialog>
    {error && <Button onClick={load}>Ошибка · Повторить</Button>}
    {!rows && !error && 'Загрузка…'}
    {rows?.map(row => <div key={row.id} className="wh-device">
      <span>{row.label}<br/><small>Вход {new Date(row.created).toLocaleString('ru')}</small></span>
      {row.current ? 'Этот сеанс' : <Button color="error" onClick={()=>setConfirm(row)}>Завершить</Button>}
    </div>)}
  </div>;
}

export function useTogether(chat, messages) {
  const [snapshot,setSnapshot] = useState({});
  const [error,setError] = useState('');
  const revision = useRef(0);
  const path = '/together/'+chat;
  const ids = (messages ?? []).map(m=>m.messageId).filter(id=>uuid.test(id)).join(',');
  const read = useCallback(async () => {
    if (!uuid.test(chat)) return;
    const seq = ++revision.current;
    const list = ids ? ids.split(',') : [];
    const byId = {};
    do {
      const {data} = await api.post(path+'/state',{messages:list.splice(0,500)});
      if (revision.current !== seq) return;
      for (const r of data.reactions) ((byId[r.message] ??= {}).reactions ??= []).push(r);
      for (const t of data.timers) (byId[t.message] ??= {}).due = t.due;
    } while (list.length);
    setSnapshot(old=>old.chat===chat && JSON.stringify(old.byId)===JSON.stringify(byId) ? old : {chat,byId});
  },[chat,ids,path]);
  useEffect(()=>{
    let timer, closed = false;
    async function poll() {
      try { if (!document.hidden) await read(); }
      catch { /* Retry without interrupting chat. */ }
      if (!closed) timer=setTimeout(poll,3500);
    }
    poll();
    return ()=>{ closed=true; clearTimeout(timer); revision.current++; };
  },[read]);
  async function send(change) {
    try { await api.post(path,change); await read(); setError(''); return true; }
    catch { setError('Не удалось выполнить действие. Проверьте подключение и права.'); return false; }
  }
  return {...(snapshot.chat===chat ? snapshot : {}),send,error,clear:()=>setError('')};
}

export function MessageTools({room,id}) {
  const [anchor,setAnchor] = useState(null);
  if (!uuid.test(id)) return null;
  const {reactions=[],due} = room.byId?.[id.toLowerCase()] ?? {};
  const react = emoji => {
    setAnchor(null);
    room.send({kind:reactions.some(r=>r.emoji===emoji && r.mine)?'remove':'add',message:id,emoji});
  };
  return <div className="wh-react" onClick={e=>e.stopPropagation()}>
    {reactions.map(r=><button type="button" key={r.emoji} aria-pressed={r.mine} onClick={()=>react(r.emoji)}>{r.emoji} {r.count}</button>)}
    {due && <small>Удалится {new Date(due).toLocaleString('ru')}</small>}
    <button type="button" className="wh-plus" title="Выбрать эмодзи" onClick={e=>setAnchor(e.currentTarget)}><AddReactionOutlined sx={{fontSize:18}}/></button>
    <Popover open={!!anchor} anchorEl={anchor} onClose={()=>setAnchor(null)}
      slotProps={{paper:{sx:{borderRadius:3,overflow:'hidden',width:'min(356px,92vw)',background:'var(--surface,#252730)'}}}}>
      <div style={{height:'min(370px,65vh)',display:'flex'}}><EmojiPicker embedded onEmojiSelect={react}/></div>
    </Popover>
  </div>;
}
