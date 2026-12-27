import { useState, useEffect, useRef, useCallback } from 'react';
import { Button, Dialog, DialogContent, DialogTitle, TextField, Stack, Popover } from '@mui/material';
import PublicIcon from '@mui/icons-material/Public';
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
    let page;
    do {
      const {data} = await api.post(path+'/state',{messages:list.splice(0,500)});
      if (revision.current !== seq) return;
      page = data.page;
      for (const r of data.reactions) ((byId[r.message] ??= {}).reactions ??= []).push(r);
      for (const t of data.timers) (byId[t.message] ??= {}).due = t.due;
    } while (list.length);
    setSnapshot(old=>old.chat===chat && JSON.stringify(old.byId)===JSON.stringify(byId) && old.page?.stamp===page?.stamp ? old : {chat,page,byId});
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

export function MessageTools({room,id,own}) {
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
    <button type="button" className="wh-plus" title={own?'Реакции и автоудаление':'Реакции'} onClick={e=>setAnchor(e.currentTarget)}><AddReactionOutlined sx={{fontSize:18}}/></button>
    <Popover open={!!anchor} anchorEl={anchor} onClose={()=>setAnchor(null)}>
      <div style={{padding:12}}>
        <div className="wh-reaction-grid">{["👍", "❤️", "😂", "🔥", "👏", "😍", "🥰", "😁", "🤣", "🤔", "😮", "😢", "😭", "😡", "👎", "🤝", "🙏", "🎉", "💯", "👀", "😎", "💔", "🤯", "🤩"].map(e=><Button sx={{minWidth:36,fontSize:19}} key={e} onClick={()=>react(e)}>{e}</Button>)}</div>
        {own && <Stack><strong>Удалить для всех через</strong>
          {[[60,'Минуту'],[3600,'Час'],[86400,'Сутки'],[604800,'Неделю'],...(due?[[0,'Отменить таймер']]:[])].map(([seconds,label])=>
            <Button key={seconds} onClick={()=>{setAnchor(null);room.send({kind:'timer',message:id,seconds});}}>{label}</Button>)}
        </Stack>}
      </div>
    </Popover>
  </div>;
}

export function SharedBrowser({room}) {
  const [open,setOpen]=useState(false);
  const [url,setUrl]=useState('');
  const [joined,setJoined]=useState(false);
  const page=room.page;
  function close(){ setOpen(false); setJoined(false); }
  async function navigate(){
    const value=url.trim();
    if (value && await room.send({kind:'page',url:value.includes('://')?value:'https://'+value})) {
      setJoined(true); setUrl('');
    }
  }
  return <>
    <button type="button" title="Совместный браузер" onClick={()=>setOpen(true)}>
      <PublicIcon color={page?'success':'inherit'}/>
    </button>
    <Dialog open={open} onClose={close} maxWidth="lg" fullWidth>
      <DialogTitle>Совместный браузер</DialogTitle>
      <DialogContent>
        <p>Адрес виден всему чату. Участники могут менять страницу через эту строку. Переходы внутри сайта остаются локальными. Не отправляйте приватные ссылки.</p>
        <Stack direction="row" spacing={1}>
          <TextField fullWidth size="small" placeholder="https://…" value={url} onChange={e=>setUrl(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')navigate();}}/>
          <Button onClick={navigate} disabled={!url.trim()}>Показать</Button>
          <Button onClick={close}>Закрыть</Button>
        </Stack>
        {page && <>
          <p style={{overflowWrap:'anywhere'}}>{page.url}</p>
          {!joined && <Button variant="contained" onClick={()=>setJoined(true)}>Следовать за переходами чата</Button>}
          {page.mine && <Button onClick={()=>room.send({kind:'stop'})}>Завершить показ</Button>}
          {joined && <>
            <Button disabled={!page.canBack} onClick={()=>room.send({kind:'back'})}>← Назад</Button>
            <Button disabled={!page.canForward} onClick={()=>room.send({kind:'forward'})}>Вперёд →</Button>
            <Button onClick={()=>room.send({kind:'reload'})}>Обновить у всех</Button>
            <Button onClick={()=>navigator.clipboard.writeText(page.url)}>Скопировать адрес</Button>
            <small>Некоторые сайты запрещают встраивание.</small>
            <iframe title="Общая страница" key={page.stamp} sandbox="allow-scripts" referrerPolicy="no-referrer"
              src={page.url} style={{width:'100%',height:'56vh',border:0,background:'white'}}/>
          </>}
        </>}
      </DialogContent>
    </Dialog>
    <Dialog open={!!room.error} onClose={room.clear}><DialogContent>{room.error}<Button onClick={room.clear}>ОК</Button></DialogContent></Dialog>
  </>;
}
