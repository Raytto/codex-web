#!/usr/bin/env python3
"""Scoped terminal-history recovery. Never executes a command from a backup.

Prepare rows/files outside the write lock. Use --apply only after reviewing the
plan, source and original-file inventory. No full DB/whole-table checks in the
transaction. The in-DB receipt is authoritative after any interrupted client.
"""
import argparse, hashlib, json, os, pathlib, sqlite3, time

TABLES = ['conversations', 'messages', 'jobs', 'files', 'agent_engine_sessions',
          'agent_job_sessions', 'job_events', 'job_event_sequences', 'voice_transcriptions']
RECEIPT_SQL = '''CREATE TABLE IF NOT EXISTS maintenance_restorations (
 conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
 plan_sha256 TEXT NOT NULL, receipt_json TEXT NOT NULL)'''
def quote(name):
    if not name.replace('_', '').isalnum(): raise ValueError('invalid identifier')
    return '"' + name + '"'
def connect(file, write=False):
    db = sqlite3.connect(pathlib.Path(file).resolve().as_uri() + ('?mode=rw' if write else '?mode=ro'), uri=True, timeout=.1, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA foreign_keys=ON')
    return db
def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
def prepare(source, live, cid, uid, notice, timestamp):
    conv = source.execute('SELECT * FROM conversations WHERE id=?', (cid,)).fetchone()
    if conv is None or conv['user_id'] != uid: raise ValueError('source owner mismatch')
    conv = dict(conv)
    project = live.execute('SELECT user_id FROM projects WHERE id=?', (conv['project_id'],)).fetchone()
    if project is None or project[0] != uid: raise ValueError('project owner mismatch')
    conv.update(codex_thread_id=None, status='idle', deleted_at=None, deletion_state='active', cleanup_error=None,
                archived_at=None, rollout_bytes=0, context_input_tokens=None, context_window_tokens=None,
                context_usage_updated_at=None, unread_anchor_message_id=None)
    rows = {'conversations': [conv]}
    for table in TABLES[1:]:
        if table in ('job_events', 'job_event_sequences', 'agent_job_sessions'):
            query = 'SELECT * FROM '+quote(table)+' WHERE job_id IN (SELECT id FROM jobs WHERE conversation_id=?)'
            if table == 'job_events': query += ' ORDER BY job_id,seq'
        else:
            query = 'SELECT * FROM '+quote(table)+' WHERE conversation_id=? ORDER BY rowid'
        rows[table] = [dict(r) for r in source.execute(query, (cid,))]
    if any(r['status'] != 'completed' or r['finalization_state'] != 'published' for r in rows['jobs']): raise ValueError('only terminal published jobs may be restored')
    if any(r['thread_segment_id'] for r in rows['jobs'] + rows['messages']): raise ValueError('thread segments require a separate recovery plan')
    if any(r['pending_prompt_id'] or r['composer_draft_id'] for r in rows['files']): raise ValueError('active file dependencies')
    for r in rows['agent_engine_sessions']: r['native_id'] = None
    for r in rows['voice_transcriptions']:
        if r['status'] != 'processed': raise ValueError('only processed voice metadata may be restored')
        if r['pending_prompt_id'] and not live.execute('SELECT 1 FROM pending_prompts WHERE id=?',(r['pending_prompt_id'],)).fetchone(): r['pending_prompt_id'] = None
    notice_id = __import__('uuid').uuid5(__import__('uuid').NAMESPACE_URL, 'codex-web:restore:'+cid+':'+digest(notice)).hex
    rows['messages'].append(dict(id=notice_id, conversation_id=cid, role='assistant', content=notice, created_at=timestamp))
    # Targeted FK validation before acquiring the write lock, not PRAGMA
    # foreign_key_check(table), which scans every unrelated historical row.
    for table, items in rows.items():
        for fk in live.execute('PRAGMA foreign_key_list('+quote(table)+')'):
            if fk['seq'] != 0: raise ValueError('composite FK needs explicit validation')
            parent, column, target = fk['table'], fk['from'], fk['to']
            internal = {r.get(target) for r in rows.get(parent, [])}
            for value in {r.get(column) for r in items} - {None} - internal:
                if not live.execute('SELECT 1 FROM '+quote(parent)+' WHERE '+quote(target)+'=? LIMIT 1',(value,)).fetchone(): raise ValueError('missing reference: '+table+'.'+column)
    return rows

def summary(rows): return {t: len(r) for t,r in rows.items()}
def insert(db, table, rows):
    # Notice has fewer columns than historical messages; group by exact keys.
    groups = {}
    for row in rows: groups.setdefault(tuple(row), []).append(tuple(row.values()))
    for cols, values in groups.items():
        sql = 'INSERT INTO '+quote(table)+' ('+','.join(map(quote,cols))+') VALUES ('+','.join('?' for _ in cols)+')'
        if table == 'job_event_sequences': sql += ' ON CONFLICT(job_id) DO UPDATE SET high_water=MAX(high_water,excluded.high_water)'
        db.executemany(sql, values)
def transaction(db, operation, lock_ms, wait_ms=10000):
    deadline=time.monotonic()+wait_ms/1000
    while True:
        try: db.execute('BEGIN IMMEDIATE'); break
        except sqlite3.OperationalError as e:
            if getattr(e,'sqlite_errorcode',0) & 255 not in (5,6) or time.monotonic()>=deadline: raise
            time.sleep(.1)
    started=time.monotonic()
    db.set_progress_handler(lambda:int((time.monotonic()-started)*1000>lock_ms),1000)
    try:
        db.execute('PRAGMA defer_foreign_keys=ON')
        operation()
        if (time.monotonic()-started)*1000>lock_ms: raise TimeoutError('restore write budget exceeded')
        db.execute('COMMIT')
        return round((time.monotonic()-started)*1000,3)
    except BaseException:
        db.set_progress_handler(None,0)
        if db.in_transaction: db.execute('ROLLBACK')
        raise
    finally: db.set_progress_handler(None,0)

def commit(db, rows, *, lock_ms=1500, wait_ms=10000):
    cid=rows['conversations'][0]['id'];plan=digest(rows)
    db.execute(RECEIPT_SQL)
    old=db.execute('SELECT * FROM maintenance_restorations WHERE conversation_id=?',(cid,)).fetchone()
    if old and old['plan_sha256']!=plan: raise ValueError('receipt belongs to another plan')
    receipt=json.loads(old['receipt_json']) if old else {'conversation_id':cid,'plan_sha256':plan,'counts':summary(rows),
        'native_reset':True,'autonomous_work_restored':False,'phase':'staging','event_offset':0,'max_transaction_ms':0,'transactions':0}
    if receipt.get('phase','complete')=='complete': return receipt
    def save(): db.execute('UPDATE maintenance_restorations SET receipt_json=? WHERE conversation_id=? AND plan_sha256=?',(json.dumps(receipt),cid,plan))
    def guarded(operation):
        def attempt():
            current=db.execute('SELECT plan_sha256,receipt_json FROM maintenance_restorations WHERE conversation_id=?',(cid,)).fetchone()
            state=json.loads(current['receipt_json']) if current else None
            if not current or current['plan_sha256']!=plan or state['event_offset']!=receipt['event_offset'] or state['phase']!=receipt['phase']: raise ValueError('concurrent restoration changed receipt')
            conv=db.execute('SELECT user_id,deletion_state FROM conversations WHERE id=?',(cid,)).fetchone()
            if not conv or conv['user_id']!=rows['conversations'][0]['user_id'] or conv['deletion_state']!='restoring': raise ValueError('staged conversation changed')
            operation();save()
        ms=transaction(db,attempt,lock_ms,wait_ms)
        receipt['max_transaction_ms']=max(receipt['max_transaction_ms'],ms);receipt['transactions']+=1
    if not old:
        def initial():
            if db.execute('SELECT 1 FROM conversations WHERE id=?',(cid,)).fetchone(): raise ValueError('target already exists without matching receipt')
            conv=rows['conversations'][0]
            if not db.execute('SELECT 1 FROM projects WHERE id=? AND user_id=?',(conv['project_id'],conv['user_id'])).fetchone(): raise ValueError('project changed')
            staged=dict(conv,deleted_at='1970-01-01T00:00:00.000Z',deletion_state='restoring')
            insert(db,'conversations',[staged])
            for table in TABLES[1:]:
                if table!='job_events': insert(db,table,rows[table])
            # Only newly generated empty bookkeeping inside this uncommitted
            # terminal import; never touch other conversations/workflows.
            if db.execute("SELECT 1 FROM sqlite_master WHERE name='workflow_conversations'").fetchone():
                ids=[r[0] for r in db.execute('SELECT workflow_id FROM workflow_conversations WHERE conversation_id=?',(cid,))]
                for wid in ids:
                    if db.execute('SELECT 1 FROM workflow_conversations WHERE workflow_id=? AND conversation_id<>?',(wid,cid)).fetchone(): raise ValueError('unexpected shared workflow')
                    if db.execute('SELECT 1 FROM workflow_runs WHERE workflow_id=?',(wid,)).fetchone(): raise ValueError('unexpected active workflow')
                    db.execute('DELETE FROM workflow_conversations WHERE workflow_id=?',(wid,));db.execute('DELETE FROM workflows WHERE id=?',(wid,))
            db.execute('INSERT INTO maintenance_restorations VALUES(?,?,?)',(cid,plan,json.dumps(receipt)))
        receipt['max_transaction_ms']=transaction(db,initial,lock_ms,wait_ms);receipt['transactions']+=1
    events=rows['job_events']
    while receipt['event_offset']<len(events):
        offset=receipt['event_offset'];batch=events[offset:offset+128]
        def chunk():
            insert(db,'job_events',batch);receipt['event_offset']=offset+len(batch)
        guarded(chunk)
        time.sleep(.02) # release the writer between chunks for normal traffic
    # All indexed row/hash comparisons happen outside the write transaction.
    verify(db,rows,staged=True)
    def publish():
        db.execute("UPDATE conversations SET deleted_at=NULL,deletion_state='active' WHERE id=? AND deletion_state='restoring'",(cid,))
        receipt['phase']='complete'
    guarded(publish)
    return receipt

def verify(db, rows, staged=False):
    cid = rows['conversations'][0]['id']; result = {}
    for table, items in rows.items():
        pk = [r['name'] for r in db.execute('PRAGMA table_info('+quote(table)+')') if r['pk']]
        for expected in items:
            if staged and table=='conversations': expected=dict(expected,deleted_at='1970-01-01T00:00:00.000Z',deletion_state='restoring')
            actual = db.execute('SELECT * FROM '+quote(table)+' WHERE '+' AND '.join(quote(k)+'=?' for k in pk),tuple(expected[k] for k in pk)).fetchone()
            if actual is None or any(actual[k] != v for k,v in expected.items()): raise ValueError('post-commit mismatch: '+table)
        result[table] = len(items)
    marker = db.execute('SELECT plan_sha256 FROM maintenance_restorations WHERE conversation_id=?',(cid,)).fetchone()
    if marker is None or marker[0] != digest(rows): raise ValueError('commit marker missing')
    return result

def main():
    p=argparse.ArgumentParser();p.add_argument('--snapshot',required=True);p.add_argument('--database',required=True);p.add_argument('--conversation',required=True);p.add_argument('--owner',required=True);p.add_argument('--notice-file',required=True);p.add_argument('--timestamp',required=True);p.add_argument('--receipt',required=True);p.add_argument('--apply',action='store_true');p.add_argument('--lock-ms',type=int,default=1500)
    a=p.parse_args();os.umask(0o077)
    if not 1 <= a.lock_ms <= 2000: raise ValueError('write budget must be <= 2000 ms')
    with connect(a.snapshot) as source, connect(a.database) as live:
        rows=prepare(source,live,a.conversation,a.owner,pathlib.Path(a.notice_file).read_text(),a.timestamp)
    result={'plan_sha256':digest(rows),'counts':summary(rows),'applied':False}
    if a.apply:
        db=connect(a.database,True)
        try: result.update(commit(db,rows,lock_ms=a.lock_ms))
        finally: db.close()
        # An independent connection establishes actual committed visibility.
        db=connect(a.database)
        try: result['verified_counts']=verify(db,rows)
        finally: db.close()
        result['applied']=True
    target=pathlib.Path(a.receipt);tmp=target.with_suffix('.tmp');tmp.write_text(json.dumps(result,ensure_ascii=False,indent=2));os.replace(tmp,target)
    print(json.dumps(result,ensure_ascii=False))
if __name__=='__main__': main()
