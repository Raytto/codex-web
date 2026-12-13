import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppDatabase } from '../server/db.js';

test('retries of one creation retain the original conversation after it acquires a draft', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opening-draft-'));
  const db = new AppDatabase(root, undefined, false);
  try {
    const old = db.createConversation(randomUUID(),'已有会话');
    const project = db.createProject(randomUUID(),old.user_id,'draft',root);
    const selection = {model:'gpt-test',reasoningEffort:'low'};
    const open = (requestId: string) => db.createOrReuseEmptyConversation(randomUUID(),selection,old.user_id,project.id,undefined,requestId,false);
    const token = randomUUID(), first = open(token);
    db.sqlite.prepare('INSERT INTO composer_drafts(conversation_id,content,created_at,updated_at) VALUES(?,?,?,?)')
      .run(first.conversation.id,'新草稿',new Date().toISOString(),new Date().toISOString());
    assert.equal(open(token).conversation.id,first.conversation.id);
    assert.notEqual(open(randomUUID()).conversation.id,first.conversation.id);
    assert.notEqual(first.conversation.id,old.id);
  } finally { db.close(); fs.rmSync(root,{recursive:true,force:true}); }
});
