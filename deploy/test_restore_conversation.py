import importlib.util, pathlib, sqlite3, tempfile, unittest, subprocess, sys, os, signal
spec=importlib.util.spec_from_file_location('restore',pathlib.Path(__file__).with_name('restore-conversation.py'));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class RecoveryTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.file=pathlib.Path(self.temp.name)/'fixture.sqlite';self.db=sqlite3.connect(self.file,isolation_level=None);self.db.row_factory=sqlite3.Row
  self.db.executescript('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES("u"); CREATE TABLE projects(id TEXT PRIMARY KEY,user_id TEXT REFERENCES users); INSERT INTO projects VALUES("p","u"); CREATE TABLE conversations(id TEXT PRIMARY KEY,user_id TEXT REFERENCES users,project_id TEXT REFERENCES projects, deleted_at TEXT,deletion_state TEXT); CREATE TABLE jobs(id TEXT PRIMARY KEY,conversation_id TEXT REFERENCES conversations); CREATE TABLE job_events(job_id TEXT REFERENCES jobs,seq INTEGER,payload TEXT,PRIMARY KEY(job_id,seq)); CREATE TABLE job_event_sequences(job_id TEXT PRIMARY KEY REFERENCES jobs,high_water INTEGER); CREATE TRIGGER observe AFTER INSERT ON job_events BEGIN INSERT INTO job_event_sequences VALUES(NEW.job_id,NEW.seq) ON CONFLICT(job_id) DO UPDATE SET high_water=MAX(high_water,NEW.seq); END;')
  for t in ('messages','files','agent_engine_sessions','agent_job_sessions','voice_transcriptions'):self.db.execute('CREATE TABLE '+t+'(id TEXT PRIMARY KEY)')
  self.rows={t:[] for t in m.TABLES};self.rows.update(conversations=[dict(id='c',user_id='u',project_id='p',deleted_at=None,deletion_state='active')],jobs=[dict(id='j',conversation_id='c')],job_events=[dict(job_id='j',seq=i,payload='x'*100) for i in range(1,1001)],job_event_sequences=[dict(job_id='j',high_water=2000)])
 def tearDown(self):self.db.close();self.temp.cleanup()
 def test_trigger_watermark_receipt_and_reentry(self):
  r=m.commit(self.db,self.rows);self.assertEqual(self.db.execute('select high_water from job_event_sequences').fetchone()[0],2000);m.verify(self.db,self.rows);self.assertEqual(m.commit(self.db,self.rows)['plan_sha256'],r['plan_sha256'])
  altered=dict(self.rows);altered['jobs']=[]
  with self.assertRaises(ValueError):m.commit(self.db,altered)
 def test_budget_rolls_back(self):
  with self.assertRaises((TimeoutError,sqlite3.OperationalError)):m.commit(self.db,self.rows,lock_ms=0)
  self.assertEqual(self.db.execute('select count(*) from conversations').fetchone()[0],0)
 def test_killed_writer_rolls_back_then_retry_is_safe(self):
  import json
  rows=pathlib.Path(self.temp.name)/'rows.json';rows.write_text(json.dumps(self.rows))
  code='''import sys,importlib.util,json,time
s=importlib.util.spec_from_file_location('restore',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
r=json.load(open(sys.argv[3]));d=m.connect(sys.argv[2],True);original=m.insert
def paused(db,table,items):
 original(db,table,items)
 if table=='job_events':print('inside',flush=True);time.sleep(10)
m.insert=paused;m.commit(d,r)
'''
  p=subprocess.Popen([sys.executable,'-c',code,str(pathlib.Path(m.__file__)),str(self.file),str(rows)],stdout=subprocess.PIPE,text=True)
  try:
   self.assertEqual(p.stdout.readline().strip(),'inside');p.kill();p.wait(timeout=5)
  finally:
   if p.poll() is None:p.kill();p.wait()
   p.stdout.close()
  self.assertEqual(self.db.execute("select deletion_state from conversations").fetchone()[0],'restoring');m.commit(self.db,self.rows);m.verify(self.db,self.rows)
 def test_conflicting_target_is_not_overwritten(self):
  self.db.execute('insert into conversations values("c","u","p",NULL,"active")')
  with self.assertRaises(ValueError):m.commit(self.db,self.rows)
  self.assertEqual(self.db.execute('select count(*) from jobs').fetchone()[0],0)
if __name__=='__main__':unittest.main()
