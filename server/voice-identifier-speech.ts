const alphabet = 'Alfa Bravo Charlie Delta Echo Foxtrot Golf Hotel India Juliett Kilo Lima Mike November Oscar Papa Quebec Romeo Sierra Tango Uniform Victor Whiskey X-ray Yankee Zulu'.split(' ');
const digits = 'zero one two three four five six seven eight nine'.split(' ');

export function voiceIdentifierLiterals(text: string) {
  return [...text.matchAll(/(?:verification\s+(?:word|code)|验证词|校验词|验证码|校验码|口令)\s*(?:(?:is|was|为|是)\s*|[:：=]\s*|(?=[`"“「]))[`"“「]?(?<![A-Za-z0-9_-])([A-Za-z][A-Za-z0-9_-]{1,23})(?=$|[\s`"'”」,.;:，。；])/gi)]
    .map(m=>m[1]).filter(v=>!/^(?:unknown|none|null|not|to|will|pending|later|missing|unavailable|is|was)$/i.test(v));
}

// This is a character pronunciation dictionary, never a parser of current facts.
// Only text already supplied to the call is eligible; corrections keep authority.
export function voiceIdentifierSpeechForms(text: string) {
  const labelled = /verification[\s_-]*(?:word|code|value)|验证词|校验词|验证码|校验码|口令/i.test(text);
  const tokens = new Set<string>(voiceIdentifierLiterals(text));
  for (const match of text.matchAll(/(?<![A-Za-z0-9_-])[A-Za-z0-9][A-Za-z0-9_-]{1,31}(?![A-Za-z0-9_-])/g)) {
    const token=match[0];
    if(token.length>24||!/[A-Za-z]/.test(token)||/^\d{4}-\d{2}-/.test(token))continue;
    if(/[0-9]/.test(token)||(labelled&&/^[A-Z][A-Z_-]+$/.test(token)))tokens.add(token);
  }
  const forms:{literal:string;spoken:string}[]=[];
  for(const literal of [...tokens].sort((a,b)=>Number(/[0-9]/.test(b))-Number(/[0-9]/.test(a))||a.length-b.length)){
    const spoken=[...literal].map(c=>c==='-'?'dash':c==='_'?'underscore':/[0-9]/.test(c)?digits[Number(c)]:
      (c===c.toLowerCase()?'lowercase ':'')+alphabet[c.toUpperCase().charCodeAt(0)-65]).join(', ');
    const form={literal,spoken};
    if(forms.length>=8||JSON.stringify([...forms,form]).length>1200)continue;
    forms.push(form);
  }
  return forms;
}

export function voiceIdentifierSpeechReference(text: string) {
  const forms=voiceIdentifierSpeechForms(text);
  return forms.length?'\nCharacter pronunciation reference, computed from literal characters in the supplied data. This does not verify a value or make an old value current; newer corrections still take precedence.\n'+JSON.stringify({identifierSpeechForms:forms}):'';
}
