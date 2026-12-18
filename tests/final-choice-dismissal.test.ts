import test from 'node:test';
import assert from 'node:assert/strict';
import { dismissQuestion, hiddenQuestions } from '../src/final-choice-dismissal.js';

test('dismiss only the original question, retain siblings and show the next reply', t => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const saved = new Map<string,string>();
  Object.defineProperty(globalThis, 'localStorage', {configurable:true, value: {
    getItem: (k:string) => saved.get(k), setItem: (k:string,v:string) => saved.set(k,v)
  }});
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'localStorage', before);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  assert.deepEqual(dismissQuestion('a','m',1), [1]);
  assert.deepEqual(hiddenQuestions('a','m'), [1]);
  assert.deepEqual(hiddenQuestions('a','next'), []);
  assert.deepEqual(hiddenQuestions('b','m'), []);
  assert.deepEqual(dismissQuestion('a','m',1), [1]);
  assert.deepEqual(dismissQuestion('a','m',2), [1,2]);
  assert.deepEqual(dismissQuestion('a','next',0), [0]);
  assert.equal(saved.size,1);
  Object.defineProperty(globalThis,'localStorage',{get(){throw new Error('storage denied');},configurable:true});
  assert.deepEqual(dismissQuestion('private','m',0), [0]);
  assert.deepEqual(hiddenQuestions('private','m'), [0]);
});
