import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Close, RotateRight, Flip, RestartAlt, PlayArrow, Pause, VolumeOff, VolumeUp } from '@mui/icons-material';
import './MediaStudio.css';

const original = { light:100, contrast:100, color:100, warmth:0, turn:0, flip:false, ratio:0, zoom:100, x:50, y:50 };
const looks = { 'Исходный':[100,100,100,0], 'Яркий':[104,113,135,0], 'Плёнка':[105,92,82,27], 'Ч/Б':[100,118,0,0], 'Сумерки':[90,120,72,8] };
const ratios = {'Оригинал':0,'1:1':1,'4:5':.8,'9:16':9/16,'16:9':16/9};
const clock = n => Math.floor(n/60)+':'+(n%60).toFixed(1).padStart(4,'0');
function render(canvas,source,opts,limit) {
  const w = source.videoWidth || source.naturalWidth;
  const h = source.videoHeight || source.naturalHeight;
  if (!w || !h) return;
  const odd = opts.turn%2;
  const aspect = opts.ratio ? (odd ? 1/opts.ratio : opts.ratio) : w/h;
  const cw = Math.min(w,h*aspect)*100/opts.zoom;
  const ch = cw/aspect;
  const scale = Math.min(1,limit/Math.max(cw,ch));
  const width = Math.max(2,Math.round((odd?ch:cw)*scale/2)*2);
  const height = Math.max(2,Math.round((odd?cw:ch)*scale/2)*2);
  if (canvas.width!==width) canvas.width=width;
  if (canvas.height!==height) canvas.height=height;
  const ctx=canvas.getContext('2d');
  ctx.save();
  ctx.clearRect(0,0,width,height);
  ctx.translate(width/2,height/2);
  ctx.scale(opts.flip?-1:1,1);
  ctx.rotate(opts.turn*Math.PI/2);
  ctx.filter='brightness('+opts.light+'%) contrast('+opts.contrast+'%) saturate('+opts.color+'%) sepia('+opts.warmth+'%)';
  const dw=odd?height:width, dh=odd?width:height;
  ctx.drawImage(source,(w-cw)*opts.x/100,(h-ch)*opts.y/100,cw,ch,-dw/2,-dh/2,dw,dh);
  ctx.restore();
}

async function encode(source,canvas,opts,start,end,mute,signal,progress) {
  const type=['video/mp4;codecs=avc1.42E01E,mp4a.40.2','video/webm;codecs=vp9,opus','video/webm']
    .find(t=>window.MediaRecorder?.isTypeSupported(t));
  if (!type || !canvas.captureStream) throw Error('Браузер не поддерживает экспорт видео');
  const video=document.createElement('video');
  video.playsInline=true;
  const audio=mute?null:new AudioContext();
  const stream=canvas.captureStream(30);
  let frame, recorder, timeout;
  try {
    if (audio) {
      await audio.resume();
      const out=audio.createMediaStreamDestination();
      audio.createMediaElementSource(video).connect(out);
      stream.addTrack(out.stream.getAudioTracks()[0]);
    } else video.muted=true;
    const chunks=[];
    return await new Promise((resolve,reject)=>{
      const fail=()=>reject(Error('Не удалось сохранить видео. Проверьте формат и повторите попытку.'));
      const cancel=()=>reject(new DOMException('Отменено','AbortError'));
      signal.addEventListener('abort',cancel,{once:true});
      if (signal.aborted) return cancel();
      timeout=setTimeout(fail,(end-start+35)*1000);
      video.onerror=fail;
      video.ontimeupdate=()=>{if(video.currentTime>=end && recorder?.state==='recording'){video.pause();recorder.stop();}};
      video.onloadedmetadata=()=>{video.currentTime=start;};
      video.onseeked=async()=>{
        video.onseeked=null;
        try {
          render(canvas,video,opts,1920);
          recorder=new MediaRecorder(stream,{mimeType:type,videoBitsPerSecond:8000000});
          recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
          recorder.onerror=fail;
          recorder.onstop=()=>chunks.length?resolve(new Blob(chunks,{type:type.split(';')[0]})):fail();
          const stop=()=>{video.pause(); if(recorder.state==='recording')recorder.stop();};
          video.onended=stop;
          const tick=()=>{
            if (signal.aborted || recorder.state!=='recording') return;
            if (video.currentTime>=end) return stop();
            render(canvas,video,opts,1920);
            progress(Math.round(100*(video.currentTime-start)/(end-start)));
            frame=requestAnimationFrame(tick);
          };
          recorder.start(1000);
          await video.play();
          tick();
        } catch { fail(); }
      };
      video.src=source.src;
    });
  } finally {
    cancelAnimationFrame(frame);
    clearTimeout(timeout);
    if(recorder?.state==='recording') recorder.stop();
    stream.getTracks().forEach(t=>t.stop());
    video.pause(); video.removeAttribute('src'); video.load();
    await audio?.close();
  }
}

export default function MediaStudio({item,done,close}) {
  const src=useRef(), canvas=useRef(), abort=useRef();
  const [opts,set]=useState(original), [ready,loaded]=useState(false), [error,fail]=useState('');
  const [duration,length]=useState(0), [start,from]=useState(0), [end,to]=useState(0);
  const [playing,play]=useState(false), [mute,silence]=useState(false), [time,position]=useState(0);
  const [progress,report]=useState(null), [compare,hold]=useState(false);
  const busy=progress!==null, video=item.isVideo;
  useEffect(()=>()=>abort.current?.abort(),[]);
  useEffect(()=>{
    if(!ready || busy) return;
    let frame;
    function draw(){
      if(video && src.current.currentTime>=end && !src.current.paused) src.current.currentTime=start;
      render(canvas.current,src.current,compare?original:opts,1280);
      if(playing) frame=requestAnimationFrame(draw);
    }
    draw();
    return ()=>cancelAnimationFrame(frame);
  },[opts,ready,playing,busy,start,end,time,compare,video]);
  const patch=p=>set(o=>({...o,...p}));
  const seek=n=>{src.current.currentTime=n;position(n);};
  async function save(){
    fail(''); report(0);
    const exportCanvas=document.createElement('canvas');
    const controller=new AbortController();
    abort.current=controller;
    try {
      let blob;
      if(video) {
        src.current.pause();
        blob=await encode(src.current,exportCanvas,opts,start,end,mute,controller.signal,report);
      } else {
        render(exportCanvas,src.current,opts,4096);
        blob=await new Promise(resolve=>exportCanvas.toBlob(resolve,item.file.type==='image/png'?'image/png':'image/jpeg',.94));
      }
      if(!blob?.size) throw Error('Не удалось сохранить файл');
      const ext=blob.type.split('/')[1].replace('jpeg','jpg');
      if(!controller.signal.aborted) done(new File([blob],item.file.name.replace(/\.[^.]+$/,'')+'-edit.'+ext,{type:blob.type}));
    } catch(e) { if(e.name!=='AbortError')fail(e.message); }
    finally {report(null);}
  }
  const slider=(title,value,min,max,update,step=1,display=value)=>(
    <label key={title}>{title}<output>{display}</output><input type="range" min={min} max={max} step={step} value={value}
      onChange={e=>update(+e.target.value)}/></label>
  );
  const invalid=()=>fail('Не удалось открыть файл в редакторе. Его можно отправить без изменений.');
  return createPortal(<div className="wh-studio" role="dialog" aria-modal="true" aria-label="Редактор медиа" onClick={e=>e.stopPropagation()}>
    <header><button title="Закрыть" onClick={()=>{abort.current?.abort();close();}}><Close/></button>
      <strong>{video?'Редактор видео':'Редактор фото'}</strong>
      <button className="apply" disabled={!ready||busy} onClick={save}>Готово</button></header>
    <section>
      {video?<video hidden ref={src} src={item.url} playsInline muted={mute} onError={invalid}
        onLoadedData={e=>{
          const v=e.currentTarget;
          const init=()=>{
            const d=Number.isFinite(v.duration)?v.duration:v.currentTime;
            if(!d || d>1e8) return invalid();
            length(d);to(d);v.currentTime=0;loaded(true);
          };
          if(Number.isFinite(v.duration)) init();
          else { v.addEventListener('seeked',init,{once:true});v.currentTime=1e9; }
        }}
        onTimeUpdate={e=>position(e.target.currentTime)} onSeeked={()=>{if(!busy && src.current)render(canvas.current,src.current,opts,1280);}}
        onPlay={()=>play(true)} onPause={()=>play(false)}/>:
        <img hidden ref={src} alt="" src={item.url} onLoad={()=>loaded(true)} onError={invalid}/>}
      <canvas ref={canvas} hidden={!ready}/>
      {error && <p role="alert">{error}</p>}
      {busy && <p>Сохранение · {progress}% {video && '· Оставьте окно открытым'} <button onClick={()=>abort.current.abort()}>Отмена</button></p>}
    </section>
    <fieldset disabled={busy||!ready}>
      {video && <><div><button title="Пуск или пауза" onClick={()=>{if(playing)src.current.pause();else{if(time>=end || time<start)seek(start);src.current.play();}}}>{playing?<Pause/>:<PlayArrow/>}</button>
        <button title="Отключить звук" aria-pressed={mute} onClick={()=>silence(!mute)}>{mute?<VolumeOff/>:<VolumeUp/>}</button>
        <span>{clock(time)} / {clock(duration)}</span></div>
        {slider('Начало',start,0,Math.max(0,end-.2),n=>{from(n);seek(n);},.01,clock(start))}
        {slider('Конец',end,Math.min(duration,start+.2),duration,n=>{to(n);seek(n);},.01,clock(end))}</>}
      <h3>Кадр</h3><div>
        <button title="Повернуть" onClick={()=>patch({turn:(opts.turn+1)%4})}><RotateRight/></button>
        <button title="Отразить" aria-pressed={opts.flip} onClick={()=>patch({flip:!opts.flip})}><Flip/></button>
        <button title="Сбросить всё" onClick={()=>{set(original);silence(false);from(0);to(duration);if(video)seek(0);}}><RestartAlt/></button>
        <button onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);hold(true);}} onLostPointerCapture={()=>hold(false)}>До / после</button>
      </div>
      <div>{Object.entries(ratios).map(([name,ratio])=><button key={name} aria-pressed={opts.ratio===ratio} onClick={()=>patch({ratio})}>{name}</button>)}</div>
      {[['zoom','Масштаб',100,300],['x','По горизонтали',0,100],['y','По вертикали',0,100]].map(([k,t,l,h])=>slider(t,opts[k],l,h,n=>patch({[k]:n})))}
      <h3>Цвет</h3>
      <div>{Object.entries(looks).map(([name,[light,contrast,color,warmth]])=><button key={name} onClick={()=>patch({light,contrast,color,warmth})}>{name}</button>)}</div>
      {[['light','Яркость',35,165],['contrast','Контраст',35,165],['color','Насыщенность',0,200],['warmth','Сепия',0,100]].map(([k,t,l,h])=>slider(t,opts[k],l,h,n=>patch({[k]:n})))}
    </fieldset>
  </div>,document.body);
}
