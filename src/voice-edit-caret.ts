// Preserve a caret through insertions and replacements. If a user replaces
// the entire span containing it, keep their replacement before the voice.
export function moveVoiceCaret(before:string,after:string,position:number) {
  let start=0;
  while(start<before.length && start<after.length && before[start]===after[start])start++;
  if(position<=start)return position;
  let end=before.length,until=after.length;
  while(end>start && until>start && before[end-1]===after[until-1]){end--;until--;}
  const offset=position>=end?position+until-end:until;
  return offset>0 && /[\uD800-\uDBFF]/.test(after[offset-1]) && /[\uDC00-\uDFFF]/.test(after[offset]??'') ? offset+1:offset;
}

// Use the same UTF-16 offsets for local dictation and durable server edits.
// A later recording cannot pass an unresolved earlier one, even if the user
// moves the text caret backwards between recordings.
export function mergeVoiceParts(base: string, parts: ReadonlyArray<{text:string; insertAt:number}>): string {
  let result = "", from = 0;
  for (const {text, insertAt} of parts) {
    const offset = Math.max(from, Math.min(base.length, insertAt));
    result += base.slice(from, offset);
    if (result && !/\s$/.test(result) && (offset === base.length || offset === from)) result += "\n";
    result += text;
    from = offset;
  }
  return result + base.slice(from);
}
