import {useEffect,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {api,BASE_PATH,fileUrl,type WorkFile} from './api';
import {fileReaderKind} from './file-links';
import {useConversationVoice} from './conversation-voice';
import {ReaderReturnContext} from './reader/navigation';
import './call-preview.css';

export function callPreviewFileId(href:string,origin:string):string|null {
  try {
    const url=new URL(href,origin);
    if(url.origin!==origin||url.searchParams.has('download'))return null;
    const path=url.pathname.slice(BASE_PATH.length);
    if(!url.pathname.startsWith(BASE_PATH))return null;
    return path.match(/^\/(?:api\/files\/|files\/)([a-f0-9-]{36})(?:\/preview)?\/?$/i)?.[1]??null;
  }catch{return null;}
}
// Remote fetch completes after user activation. A mounted call shell claims the
// preview synchronously; outside a call the caller retains its normal behavior.
export function openCallPreview(href:string):boolean {
  return !window.dispatchEvent(new CustomEvent('pp-open-call-preview',{detail:href,cancelable:true}));
}

export function CallPreview({renderReader}:{renderReader:(id:string)=>ReactNode}) {
  const voice=useConversationVoice(),active=Boolean(voice?.owner);
  const [id,setId]=useState<string|null>(null),[file,setFile]=useState<WorkFile|null>(null),[error,setError]=useState(''),[text,setText]=useState<string|null>(null),[zoom,setZoom]=useState(1);
  const focus=useRef<HTMLElement|null>(null),panel=useRef<HTMLElement|null>(null),current=useRef<string|null>(null),media=useRef<HTMLMediaElement|null>(null);
  const preview=voice?.preview;
  function dismiss(traverse:boolean) {
    if(!current.current)return;
    current.current=null;setId(null);preview?.(false);focus.current?.focus();
    if(history.state?.callPreview){
      if(traverse)history.back();
      else history.replaceState({...history.state,callPreview:false},'',location.href);
    }
  }
  const close=()=>dismiss(true);
  // Returning to the call is a separate navigation. Do not enqueue a history
  // traversal that can race it and select the previously browsed conversation.
  const returnToCall=()=>dismiss(false);
  useEffect(()=>{
    if(!active)return;
    const open=(href:string)=>{
      const next=callPreviewFileId(href,location.origin);if(!next)return false;
      if(next===current.current){panel.current?.focus();return true;}
      if(!current.current){focus.current=document.activeElement as HTMLElement;history.pushState({...history.state,callPreview:true},'',location.href);}
      current.current=next;setFile(null);setText(null);setError('');setZoom(1);setId(next);preview?.(true);return true;
    };
    const click=(e:MouseEvent)=>{
      if(e.defaultPrevented||e.button!==0||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey)return;
      const a=(e.target as Element)?.closest?.('a');
      if(!a||a.hasAttribute('download')||a.dataset.callNewTab==='true')return;
      if(open(a.href)){e.preventDefault();e.stopPropagation();}
    };
    const remote=(e:Event)=>{if(open((e as CustomEvent<string>).detail))e.preventDefault();};
    const pop=()=>{if(current.current){current.current=null;setId(null);preview?.(false);focus.current?.focus();}};
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'&&current.current){e.preventDefault();close();}};
    document.addEventListener('click',click,true);window.addEventListener('pp-open-call-preview',remote);
    window.addEventListener('pp-close-call-preview',returnToCall);window.addEventListener('popstate',pop);document.addEventListener('keydown',escape);
    return()=>{document.removeEventListener('click',click,true);window.removeEventListener('pp-open-call-preview',remote);window.removeEventListener('pp-close-call-preview',returnToCall);window.removeEventListener('popstate',pop);document.removeEventListener('keydown',escape);};
  },[active,preview]);
  useEffect(()=>{if(!active)close();},[active]);
  useEffect(()=>{
    if(!id)return;
    panel.current?.focus();const abort=new AbortController();
    void api.filePreview(id,abort.signal).then(async result=>{
      if(abort.signal.aborted)return;setFile(result.file);
      if(/^text\/(plain|csv)/.test(result.file.mime_type)&&!fileReaderKind(result.file)){
        if(result.file.size>2*1024*1024)throw new Error('文本较大，请下载查看。');
        const response=await fetch(fileUrl(result.file),{signal:abort.signal});if(!response.ok)throw new Error('文件暂不可读，请稍后重试。');
        const body=await response.text();if(!abort.signal.aborted)setText(body);
      }
    }).catch(e=>{if(!abort.signal.aborted)setError(e instanceof Error?e.message:'预览失败');});
    return()=>abort.abort();
  },[id]);
  if(!id)return null;
  const image=file?.mime_type.startsWith('image/'),av=/^(audio|video)\//.test(file?.mime_type??'');
  return createPortal(<section ref={panel} tabIndex={-1} className="call-preview ui-dialog" role="dialog" aria-label="通话中预览">
    <header><button onClick={close}>返回聊天</button><strong>{file?.original_name??'正在打开…'}</strong>{image&&<><button onClick={()=>setZoom(v=>Math.max(.5,v-.5))} aria-label="缩小图片">−</button><button onClick={()=>setZoom(v=>Math.min(4,v+.5))} aria-label="放大图片">＋</button></>}{file&&<a data-call-new-tab="true" href={!fileReaderKind(file)?fileUrl(file):`${BASE_PATH}/files/${id}/preview`} target="_blank" rel="noreferrer">新标签页</a>}</header>
    <div className="call-preview-content">
      {error?<p role="alert">{error}</p>:file?(image?<div className="call-preview-image"><img alt={file.original_name} src={fileUrl(file)} style={{width:`${zoom*100}%`,maxWidth:'none'}} /></div>:fileReaderKind(file)?<ReaderReturnContext.Provider value={close}>{renderReader(id)}</ReaderReturnContext.Provider>:av?<div className="call-preview-media"><p>播放附件会暂停通话，避免音频互相干扰。返回原通话后可继续。</p><button onClick={()=>{voice?.pause();if(media.current){media.current.muted=false;void media.current.play();}}}>播放附件并暂停通话</button>{file.mime_type.startsWith('video/')?<video ref={el=>{media.current=el;}} src={fileUrl(file)} controls muted playsInline onPlay={()=>voice?.pause()}/>:<audio ref={el=>{media.current=el;}} src={fileUrl(file)} controls muted onPlay={()=>voice?.pause()}/>}</div>:text!==null?<pre>{text}</pre>:<p>此文件请使用下载查看。</p>):!error&&<p role="status">正在加载预览…</p>}
    </div>
  </section>,document.body);
}
