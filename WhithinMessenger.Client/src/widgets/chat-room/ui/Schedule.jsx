import React,{useState,useRef} from 'react';
import {Clock3} from 'lucide-react';
import api from '../../../shared/lib/api/apiClient';

export default function Schedule({chat,text,clear}) {
  const dialog=useRef();
  const url='/schedule/'+chat;
  const [rows,setRows]=useState([]),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function update(fn){
    setBusy(true);
    setError('');
    try {
      if(fn) await fn();
      setRows((await api.get(url)).data);
    } catch {setError('Не удалось обновить список. Проверьте соединение и время отправки.')}
    finally {setBusy(false)}
  }
  return <>
    <button type="button" className="chat-composer__action-btn" title="Запланированные сообщения" onClick={()=>{dialog.current.showModal();update()}}><Clock3 size={19}/></button>
    <dialog ref={dialog} onKeyDown={e=>{e.stopPropagation();if(e.key==='Enter')e.preventDefault()}}
      style={{margin:'auto',width:'min(410px,90vw)',maxHeight:'75vh',overflow:'auto',padding:20,borderRadius:18,background:'var(--background-secondary,#162337)',color:'var(--text-primary,#fff)',border:'1px solid #8099bb55',boxShadow:'0 15px 70px #0008'}}>
      <button type="button" style={{float:'right'}} onClick={()=>dialog.current.close()}>✕</button>
      <strong>Запланированные сообщения</strong>
      {text.trim()? <>
        <p style={{marginBlock:16,overflowWrap:'anywhere'}}>{text}</p>
        <label>Местное время <input type="datetime-local" style={{colorScheme:'dark',padding:6,background:'#19263a',color:'white'}}/></label>
        <button type="button" disabled={busy} style={{display:'block',marginBlock:12,padding:10,borderRadius:10,background:'var(--accent-color,#4562bf)',color:'white'}}
          onClick={()=>{
            const due=new Date(dialog.current.querySelector('input').value);
            if(!(due>Date.now()))return setError('Выберите время в будущем');
            if(text.length>4000)return setError('Максимум 4000 символов');
            update(async()=>{await api.post(url,{body:text.trim(),due:due.toISOString()});clear()});
          }}>Запланировать</button>
      </>:<p style={{marginBlock:14}}>Для новой отправки введите текст в чате.</p>}
      {error && <p role="alert">{error}</p>}
      {rows.map(r=><div key={r.id} style={{borderTop:'1px solid #8299ac55',paddingBlock:12,overflowWrap:'anywhere'}}>
        <button type="button" disabled={busy} style={{float:'right'}} onClick={()=>update(()=>api.delete(url+'/'+r.id))}>{r.failed?'Удалить':'Отменить'}</button>
        <small>{r.failed?'Не отправлено · ':''}{new Date(r.due).toLocaleString()}</small><p>{r.body}</p>
      </div>)}
    </dialog>
  </>
}
