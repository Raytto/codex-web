// Tab-local insurance between the last keystroke and a matching PUT receipt.
type Scope = {account:string; conversation:string; editing?:string};
export type DraftText = {content:string; quoteExcerpt:string};
type Snapshot = DraftText & {revision:string|null; latestJob:string|null};
type RemoteText = {content:string; quote_excerpt?:string|null};
type Evidence = {server:(RemoteText & {updated_at?:string})|null; submitted:RemoteText[]};
const key=({account,conversation,editing}:Scope)=>'codex-web:tab-draft:'+account+':'+conversation+':'+(editing??'input');

function read(name:string):unknown {
  try { return JSON.parse(sessionStorage.getItem(name)??'null'); } catch { return null; }
}
function write(name:string,value:unknown) {
  try {
    if(value===null)sessionStorage.removeItem(name);
    else sessionStorage.setItem(name,JSON.stringify(value));
    return true;
  } catch { return false; }
}
function isText(value:unknown):value is DraftText {
  return !!value && typeof (value as DraftText).content==='string' && typeof (value as DraftText).quoteExcerpt==='string';
}
function matches(local:DraftText,remote:RemoteText|null) {
  return local.content===(remote?.content??'') && local.quoteExcerpt===(remote?.quote_excerpt??'');
}
export function rememberDraft(scope:Scope,snapshot:Snapshot) {
  const name=key(scope);
  // Last input takes precedence over optional receipt evidence on quota pressure.
  if(!write(name,snapshot)) { write(name+':puts',null); write(name,snapshot); }
}
export function forgetDraft(scope:Scope) {
  write(key(scope),null);
  write(key(scope)+':puts',null);
}
function pendingWrites(scope:Scope):DraftText[] {
  const rows=read(key(scope)+':puts');
  return Array.isArray(rows)?rows.filter(isText):[];
}
// Keep evidence separate from input, so typing after a request starts cannot
// erase it. A failed retry must not immediately displace the last lost receipt.
export function markDraftWrite(scope:Scope,body:DraftText) {
  const rows=pendingWrites(scope).filter(t=>t.content!==body.content || t.quoteExcerpt!==body.quoteExcerpt);
  write(key(scope)+':puts',[...rows.slice(-2),body]);
}
export function matchesDraftWrite(scope:Scope,server:RemoteText|null) {
  return pendingWrites(scope).some(body=>matches(body,server));
}
export function keepDraftConflict(scope:Scope,body:DraftText) {
  if(write(key(scope)+':conflict',body))forgetDraft(scope);
}
export function discardDraftConflict(scope:Scope) {
  write(key(scope)+':conflict',null);
}
export function draftConflict(scope:Scope):DraftText|undefined {
  const copy=read(key(scope)+':conflict');
  return isText(copy)?copy:undefined;
}
export function recoverDraft(scope:Scope,revision:string|null,latestJob:string|null,evidence?:Evidence) {
  const draft=read(key(scope)) as Snapshot|null;
  if(!isText(draft))return;
  const {content,quoteExcerpt}=draft;
  const sameRevision=draft.revision===revision;
  const sameJob=scope.editing || draft.latestJob===latestJob;
  if(!scope.editing && evidence && matches(draft,evidence.server)){
    forgetDraft(scope);
    return;
  }
  // A send can enqueue a prompt without starting a job. Conversely, another
  // prompt can start while this tab is offline, without consuming this draft.
  const submitted=!scope.editing && evidence?.submitted.some(row=>
    (row.quote_excerpt??'')===quoteExcerpt && (row.content.trim()===content.trim() ||
      (!!content.trim() && row.content.startsWith(content+'\n'))));
  const lostReceipt=!scope.editing && evidence && matchesDraftWrite(scope,evidence.server);
  if(!submitted && ((sameRevision && (sameJob || evidence)) || lostReceipt)) return {content,quoteExcerpt};
  // Never put ambiguous input in Send's path. Keep a separately scoped copy
  // even after the normal clean-draft effect removes the active snapshot.
  keepDraftConflict(scope,{content,quoteExcerpt});
}

// The ordinary composer and the queued editor occupy the same textarea.
// Reopen the ordinary draft synchronously, before a delayed detail refresh
// can race the first new keystroke. An unsaved clear is a real local edit.
export function draftAfterEdit(scope:Scope,latestJob:string|null,evidence:Evidence,
  cached:DraftText|undefined,dirty:boolean):DraftText {
  if (cached && dirty) return {content:cached.content,quoteExcerpt:cached.quoteExcerpt};
  if (!cached) {
    const tab=recoverDraft(scope,evidence.server?.updated_at??null,latestJob,evidence);
    if(tab)return tab;
  }
  return {content:evidence.server?.content??'',quoteExcerpt:evidence.server?.quote_excerpt??''};
}
