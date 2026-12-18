// The timestamp protects the text and voice links. IDs also protect what the
// user actually saw, even when the save receipt reveals a late attachment.
type Draft = {updated_at:string; files:readonly {id:string}[]};
export type DraftReceipt = {revision:string|null; fileIds:string[]; receiptOnly?:boolean};

export function draftReceipt(draft:Draft|null|undefined):DraftReceipt {
  return {revision:draft?.updated_at??null,fileIds:draft?.files.map(f=>f.id)??[]};
}

export function sameDraftFiles(ids:readonly string[], draft:Draft|null|undefined) {
  const expected=new Set(ids);
  return expected.size===ids.length && ids.length===(draft?.files.length??0)
    && (!draft || draft.files.every(file=>expected.has(file.id)));
}

// Only absence means an old client. A malformed part, duplicate field, or
// recovery request without a pre-existing receipt must never start work.
export function matchesDraftReceipt(raw:unknown,draft:Draft|null|undefined) {
  if(raw===undefined)return true;
  if(typeof raw!=='string' || raw.length>4096)return false;
  try {
    const receipt=JSON.parse(raw) as DraftReceipt;
    return !receipt.receiptOnly && receipt.revision===(draft?.updated_at??null)
      && Array.isArray(receipt.fileIds) && sameDraftFiles(receipt.fileIds,draft);
  } catch {return false;}
}
