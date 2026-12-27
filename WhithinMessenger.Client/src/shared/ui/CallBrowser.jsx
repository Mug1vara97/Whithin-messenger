import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Public,Add,Close,ArrowBack,ArrowForward,Refresh,OpenInFull,CloseFullscreen} from '@mui/icons-material';
import api from '../lib/api/apiClient';
import './CallBrowser.css';

export default function CallBrowser({room,floating=false}) {
  const [open,setOpen]=useState(false);
  return <>
    <button className={'wb-open'+(floating?' wb-floating':'')} title="Совместный браузер" aria-label="Совместный браузер" onClick={()=>setOpen(true)}><Public/></button>
    {open && createPortal(<Window key={room} room={room} close={()=>setOpen(false)}/>,document.body)}
  </>;
}

function Window({room,close}) {
  const [started,start]=useState(false),[full,expand]=useState(false);
  const [frame,setFrame]=useState({tabs:[]}),[address,edit]=useState(null),[error,fail]=useState('');
  const [src,paint]=useState('');
  const commands=useRef([]),wake=useRef(null),input=useRef(),screen=useRef();
  const active=frame.tabs.find(t=>t.id===frame.active);
  const url=active?.url==='about:blank'?'':active?.url||'';
  function send(action,extra={}) {
    const queue=commands.current;
    const last=queue.at(-1);
    if(last && last.action===action && last.tab===frame.active && action==='scroll') last.y+=extra.y;
    else if(last && last.action===action && last.tab===frame.active && action==='text') last.text=(last.text+extra.text).slice(0,1500);
    else if(queue.length<40) queue.push({action,tab:frame.active,...extra});
    wake.current?.();
  }
  useEffect(()=>{
    if(!started)return;
    const controller=new AbortController();
    const {signal}=controller;
    let version='';
    async function loop(){
      while(!signal.aborted){
        const cmd=commands.current.shift()||{action:'view'};
        try {
          const {data}=await api.post('/together/'+room+'/browser',{...cmd,version},{signal,timeout:13000});
          if(signal.aborted)return;
          if(data.stopped){close();return;}
          if(data.image)paint('data:image/jpeg;base64,'+data.image);
          version=data.version;
          setFrame(data);fail('');
        } catch(e) {
          if(signal.aborted)return;
          const status=e.response?.status;
          fail(status===403?'Войдите в звонок, чтобы открыть браузер.':status===400?'Не удалось выполнить действие. Проверьте адрес.':'Браузер занят или недоступен. Повторяем подключение…');
          if(status===403){paint('');setFrame({tabs:[]});return;}
          await new Promise(resolve=>setTimeout(resolve,1300));
        }
        if(!commands.current.length && !signal.aborted)await new Promise(resolve=>{
          const timer=setTimeout(resolve,document.hidden?2500:300);
          wake.current=()=>{clearTimeout(timer);resolve();};
        });
      }
    }
    loop();
    return ()=>{controller.abort();wake.current?.();};
  },[room,started]);
  useEffect(()=>{edit(null);},[frame.active]);
  function key(e) {
    e.stopPropagation();
    if(e.key==='Escape'){e.preventDefault();close();return;}
    if(e.ctrlKey && e.code==='KeyL'){e.preventDefault();input.current?.select();return;}
    if(e.target!==screen.current || e.isComposing)return;
    if(e.ctrlKey && e.code==='KeyA')send('key',{text:'Control+a'});
    else if(e.ctrlKey || e.metaKey || e.altKey)return;
    else if(e.key.length===1)send('text',{text:e.key});
    else if(['Tab','Enter','Backspace','Delete','ArrowUp','ArrowDown','ArrowRight','ArrowLeft','Home','End'].includes(e.key))send('key',{text:e.key});
    else return;
    e.preventDefault();
  }
  const action=(title,icon,click)=><button type="button" aria-label={title} title={title} onClick={click}>{icon}</button>;
  return <div className="wb-mask" onKeyDown={key} onClick={e=>e.stopPropagation()} onMouseDown={e=>e.stopPropagation()}>
    {!started?<div className="wb-confirm" role="dialog">
      <Public/><h2>Совместный браузер</h2>
      <p>Участники звонка видят вкладки, клики и ввод текста. Не вводите пароли и личные данные.</p>
      <p>После минуты без зрителей вкладки закроются. Звук сайтов не передаётся.</p>
      <div><button onClick={close}>Отмена</button><button autoFocus onClick={()=>start(true)}>Открыть браузер</button></div>
    </div>:<div role="dialog" aria-label="Браузер звонка" className={'wb-window'+(full?' wb-full':'')}>
      <div className="wb-row">
        <div className="wb-tabs">{frame.tabs.map(tab=><div key={tab.id} className={tab.id===frame.active?'chosen':''}>
          <button title={tab.title} onClick={()=>send('select',{tab:tab.id})}>{tab.title}</button>
          {action('Закрыть вкладку',<Close/>,()=>send('close',{tab:tab.id}))}
        </div>)}</div>
        {action('Новая вкладка',<Add/>,()=>send('new'))}
        {action(full?'Свернуть':'Развернуть',full?<CloseFullscreen/>:<OpenInFull/>,()=>expand(!full))}
        {action('Выйти из просмотра',<Close/>,close)}
      </div>
      <form className="wb-row" onSubmit={e=>{e.preventDefault();send('go',{text:address??url});edit(null);screen.current?.focus();}}>
        {action('Назад',<ArrowBack/>,()=>send('go_back'))}
        {action('Вперёд',<ArrowForward/>,()=>send('go_forward'))}
        {action('Обновить',<Refresh/>,()=>send('reload'))}
        <input ref={input} autoFocus value={address??url} onFocus={e=>e.target.select()} onChange={e=>edit(e.target.value)}
          maxLength={2048} placeholder="Поиск или HTTPS-адрес" autoComplete="off" spellCheck={false}/>
        <button type="submit">Перейти</button>
      </form>
      <div className="wb-view">
        {!url?<span>{active?'Введите адрес или поисковый запрос':'Подключение к Chromium…'}</span>:
          <img ref={screen} alt="Общая страница" tabIndex={0} draggable={false} src={src}
            onPaste={e=>{e.preventDefault();send('text',{text:e.clipboardData.getData('text').slice(0,1500)});}}
            onWheel={e=>send('scroll',{y:Math.round(e.deltaY*(e.deltaMode?32:1))})}
            onClick={e=>{
              e.currentTarget.focus();
              const r=e.currentTarget.getBoundingClientRect();
              send('click',{x:Math.floor((e.clientX-r.left)*1152/r.width),y:Math.floor((e.clientY-r.top)*720/r.height)});
            }}/>}
      </div>
      <div className="wb-row wb-foot"><span>{error||frame.notice||'Общий экран · Все участники могут управлять вкладками'}</span>
        <button onClick={()=>send('stop')}>Завершить для всех</button></div>
    </div>}
  </div>;
}
