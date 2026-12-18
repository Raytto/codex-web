import crypto from 'node:crypto';
import fs from 'node:fs';

// Vite's immutable script and stylesheet names are part of index.html.
// Neither process identity nor a server-only deployment changes this digest.
export function clientDocument(entry:string, render:(template:string)=>string) {
  if (!fs.existsSync(entry)) return;
  const html = render(fs.readFileSync(entry,'utf8'));
  if (!/<script\b[^>]*\bsrc=["'][^"']*\/assets\/[^"']+\.js["']/i.test(html)) return;
  const revision=crypto.createHash('sha256').update(html).digest('hex');
  return {revision, html:html.replace(/<head>/i, '<head><meta name="codex-web-client-revision" content="'+revision+'">')};
}
