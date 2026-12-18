// An instance restart is only a transport event. Only the HTML identity of
// the code loaded in this tab can establish that a newer client is needed.
const selector = 'meta[name="codex-web-client-revision"]';
const marker = 'codex-web-client-reload-attempt';
const revisionOf = (doc:Document) => doc.querySelector<HTMLMetaElement>(selector)?.content ?? '';
const revision = /^[a-f0-9]{64}$/;

export function clientChanged(loaded: string, advertised?: string): advertised is string {
  return revision.test(loaded) && Boolean(advertised && revision.test(advertised) && advertised !== loaded);
}

export function claimClientUpdate(storage:Pick<Storage,'getItem'|'setItem'>,loaded:string,target:string):boolean {
  if (!clientChanged(loaded,target)) return false;
  const transition = loaded + '/' + target;
  if (storage.getItem(marker) === transition) return false;
  storage.setItem(marker,transition);
  return true;
}

async function verifyClient(base:string,target:string,signal:AbortSignal) {
  const url = new URL(base + '/',location.origin);
  const options:RequestInit = {signal, credentials:'same-origin', redirect:'error', cache:'no-store'};
  const index = await fetch(url,options);
  if (!index.ok || !index.headers.get('content-type')?.includes('text/html')) throw Error('client_html');
  const doc = new DOMParser().parseFromString(await index.text(),'text/html');
  if (revisionOf(doc) !== target) return false;
  const scripts = [...doc.querySelectorAll('script[type=module][src]')];
  if (!scripts.length) throw Error('client_entry');
  const resources = [...scripts,...doc.querySelectorAll('link[rel="stylesheet"][href],link[rel="modulepreload"][href]')];
  await Promise.all(resources.map(async el => {
    const resource = new URL(el.getAttribute('src') ?? el.getAttribute('href')!,url);
    if (resource.origin !== url.origin || !resource.pathname.startsWith(url.pathname+'assets/')) throw Error('client_origin');
    const res = await fetch(resource,{...options,method:'HEAD'});
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !(el.getAttribute('rel') === 'stylesheet' ? /text\/css/i : /(?:java|ecma)script/i).test(type)) throw Error('client_asset');
  }));
  return true;
}

type Status = {clientRevision?:string; maintenance:boolean};
// A status event is a hint. A fresh status, live HTML, its entry assets and
// the *current* draft state must agree at the same time. Never reload on error.
export function watchClientUpdate(base:string,status:()=>Promise<Status>,safe:()=>boolean,reload:()=>void) {
  const loaded = revisionOf(document);
  const lifetime = new AbortController();
  let next = '', checking = false, fired = false, generation = 0, retry = 0;
  let timer = 0, quietUntil = 0, composing: EventTarget|null = null;
  const safeNow = () => !lifetime.signal.aborted && !composing && navigator.onLine &&
    document.visibilityState === 'visible' && Date.now() >= quietUntil &&
    !document.activeElement?.matches('textarea:focus,input:focus,[contenteditable=true]:focus') && safe();
  const schedule = (ms:number) => {
    clearTimeout(timer);
    if (!fired && next && !lifetime.signal.aborted) timer=window.setTimeout(check,ms);
  };
  const check = async () => {
    if (checking || !next || fired || lifetime.signal.aborted) return;
    if (!safeNow()) {schedule(1500);return;}
    checking = true;
    const candidate=next, observed=generation;
    try {
      const signal=AbortSignal.any([lifetime.signal,AbortSignal.timeout(12000)]);
      const valid=await verifyClient(base,candidate,signal);
      const current=await status();
      if (observed!==generation || lifetime.signal.aborted) return;
      if (current.clientRevision!==candidate) {
        next=clientChanged(loaded,current.clientRevision)?current.clientRevision:'';
        return;
      }
      if (!valid || current.maintenance) throw Error('client_unavailable');
      if (!safeNow()) return;
      if (!claimClientUpdate(sessionStorage,loaded,candidate)) {next='';return;}
      fired=true;
      reload();
    } catch {
      retry=Math.min(retry+1,5);
    } finally {
      checking=false;
      schedule(retry?Math.min(60000,2000*2**retry):1500);
    }
  };
  const typing=(event:Event)=>{
    if(event.type==='compositionstart')composing=event.target;
    if(event.type==='compositionend'||(event.type==='focusout'&&composing===event.target))composing=null;
    generation++;quietUntil=Date.now() + (event.type==='focusout'?350:2000);
    if(next)schedule(quietUntil-Date.now()+10);
  };
  for(const event of ['compositionstart','compositionend','beforeinput','input','focusout']) {
    document.addEventListener(event,typing,{capture:true,signal:lifetime.signal});
  }
  return {
    offer(value: Status) {
      if (!clientChanged(loaded,value.clientRevision) || next===value.clientRevision || fired) return;
      next=value.clientRevision;generation++;retry=0;schedule(500);
    },
    dispose(){lifetime.abort();clearTimeout(timer);}
  };
}
