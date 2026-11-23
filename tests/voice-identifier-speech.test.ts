import test from 'node:test';
import assert from 'node:assert/strict';
import {voiceIdentifierSpeechForms,voiceIdentifierSpeechReference,voiceIdentifierLiterals} from '../server/voice-identifier-speech.js';
import {formatConversationVoiceContext} from '../server/voice-startup-context.js';

test('verified identifier pronunciation preserves D, digit order, separators and letter case',()=>{
 const forms=voiceIdentifierSpeechForms('Verification word: ORCHID-73. A second token is aB_20.');
 assert.equal(forms.find(f=>f.literal==='ORCHID-73')?.spoken,'Oscar, Romeo, Charlie, Hotel, India, Delta, dash, seven, three');
 assert.equal(forms.find(f=>f.literal==='aB_20')?.spoken,'lowercase Alfa, Bravo, underscore, two, zero');
 assert.equal(voiceIdentifierSpeechForms('Verification word: ORCHID; number 73.').find(f=>f.literal==='ORCHID')?.spoken,'Oscar, Romeo, Charlie, Hotel, India, Delta');
});
test('ordinary prose, dates and long hashes do not become truncated identifier values',()=>{
 assert.deepEqual(voiceIdentifierSpeechForms('We discussed QA and HTTP today. 2026-11-18T17; 123456.'),[]);
 assert.deepEqual(voiceIdentifierSpeechForms('ab12'.repeat(20)),[]);
 assert.deepEqual(voiceIdentifierLiterals('Verification word ISLAND.'),[]);
 assert.deepEqual(voiceIdentifierLiterals('Verification word is ISLAND.'),['ISLAND']);
 const many=Array.from({length:50},(_,i)=>'TOKEN-'+i).join(' '),forms=voiceIdentifierSpeechForms(many);
 assert.ok(forms.length<=8&&JSON.stringify(forms).length<=1200);
 assert.ok(forms.every(f=>many.includes(f.literal)));
});
test('pronunciation reference is not a current-fact assertion or restoration of omitted values',()=>{
 const source='Verification word OLD-11 is obsolete; use NEW-22 after the correction.';
 const forms=voiceIdentifierSpeechForms(source);assert.ok(forms.some(f=>f.literal==='NEW-22'));
 assert.match(voiceIdentifierSpeechReference(source),/does not verify a value or make an old value current/);
 assert.ok(!voiceIdentifierSpeechForms('Verification word NEW-22.').some(f=>f.literal==='OLD-11'));
});
test('startup supplies computed speech forms without replacing source contents or latest corrections',()=>{
 const checkpoint=JSON.stringify({projectContext:{status:'loaded',label:'Work assistant',sources:[{path:'brief.md',content:'Saved verification word: ORCHID-73.',modifiedAt:'2026-11-19',truncated:false}]},recent:[{role:'user',content:'Keep my latest correction; do not repeat the old work.'}]});
 const rendered=formatConversationVoiceContext(checkpoint);
 assert.match(rendered,/Saved verification word: ORCHID-73/);assert.match(rendered,/Keep my latest correction/);
 assert.match(rendered,/Oscar, Romeo, Charlie, Hotel, India, Delta, dash, seven, three/);
 assert.equal(JSON.parse(checkpoint).projectContext.sources[0].content,'Saved verification word: ORCHID-73.');
});
