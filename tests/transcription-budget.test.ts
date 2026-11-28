import assert from "node:assert/strict";
import test from "node:test";
import { transcriptionBudget } from "../server/transcription-budget.js";
test("short, medium and 261-second recording receive bounded duration budgets and 75 percent redundancy", () => {
 const budgets=[10,78,261.0255].map(s=>transcriptionBudget(s,[],120000,[600,1800]));
 assert.equal(budgets[0]!.attemptMs,120000);
 assert.ok(budgets[0]!.attemptMs < budgets[1]!.attemptMs && budgets[1]!.attemptMs < budgets[2]!.attemptMs);
 assert.equal(budgets[2]!.attemptMs,757122);
 for(const b of budgets){assert.equal(b.redundancy,1.75);assert.equal(b.totalMs,3*b.attemptMs+2400);}
 assert.equal(transcriptionBudget(36000,[],120000,[600,1800]).attemptMs,1800000);
});
test("history adapts conservatively within duration buckets and ignores invalid samples",()=>{
 const samples=Array.from({length:20},()=>({audioSeconds:200,elapsedMs:600000}));
 const b=transcriptionBudget(261,samples,120000,[0]);assert.equal(b.samples,20);assert.equal(b.rate,3);
 assert.equal(transcriptionBudget(261,samples.slice(0,7),120000,[]).rate,1.6);
 assert.equal(transcriptionBudget(10,samples,120000,[]).samples,0);
 assert.equal(transcriptionBudget(261,[{audioSeconds:200,elapsedMs:NaN}],120000,[]).rate,1.6);
});
