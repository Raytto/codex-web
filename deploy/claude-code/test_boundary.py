#!/usr/bin/python3
import importlib.util, json, os, pathlib, socket, subprocess, tempfile, threading, time, unittest
s=importlib.util.spec_from_file_location('b',pathlib.Path(__file__).with_name('sandbox.py'));b=importlib.util.module_from_spec(s);s.loader.exec_module(b)
class BoundaryTests(unittest.TestCase):
 @unittest.skipUnless(os.getuid()==0 and pathlib.Path('/usr/bin/bwrap').exists(),'host boundary requires root and bwrap')
 def test_web_owned_workspace_behind_private_parents_without_permission_changes(self):
  with tempfile.TemporaryDirectory(prefix='pp-claude-web-',dir='/tmp') as root:
   parent=pathlib.Path(root)/'tenant';parent.mkdir(mode=0o700);os.chown(parent,10001,10001)
   work=pathlib.Path(root)/'project';work.mkdir();home=pathlib.Path(root)/'profile';home.mkdir()
   workspace=parent/'conversation';workspace.mkdir();os.chown(workspace,10001,10001);workspace.chmod(0o770)
   upload=workspace/'input.txt';upload.write_text('original');os.chown(upload,10001,10001);upload.chmod(0o660)
   sibling=parent/'unrelated';sibling.mkdir(mode=0o700);os.chown(sibling,10001,10001)
   before=[(p.stat().st_mode,p.stat().st_uid,p.stat().st_gid) for p in [parent,workspace,upload]]
   code=f'''import os,pathlib
w=pathlib.Path({str(workspace)!r})
assert (w/'input.txt').read_text()=='original'
(w/'input.txt').write_text('updated')
(w/'result.txt').write_text('shared')
assert os.getuid()==1000 and os.getgid()==1000
assert not pathlib.Path({str(sibling)!r}).exists()
assert all(l.split()[1]=='0000000000000000' for l in open('/proc/self/status') if l.startswith('Cap'))
assert not pathlib.Path('/root/.claude/.credentials.json').exists()
'''
   self.assertEqual(b.sandbox(['/usr/bin/python3','-c',code],str(work),str(home),[str(workspace)],[],('127.0.0.1',9)),0)
   self.assertEqual([ (p.stat().st_mode,p.stat().st_uid,p.stat().st_gid) for p in [parent,workspace,upload]],before)
   self.assertEqual(upload.read_text(),'updated');self.assertEqual((workspace/'result.txt').read_text(),'shared')
   self.assertEqual((workspace/'result.txt').stat().st_gid,10001)
 @unittest.skipUnless(os.getuid()==0 and pathlib.Path('/usr/bin/bwrap').exists(),'host boundary requires root and bwrap')
 def test_private_uploads_and_live_guidance_with_root_runtime_preserve_host_metadata(self):
  with tempfile.TemporaryDirectory(prefix='pp-claude-private-',dir='/tmp') as root:
   base=pathlib.Path(root);parent=base/'tenant';parent.mkdir(mode=0o700);os.chown(parent,10001,10001)
   workspace=parent/'conversation';workspace.mkdir(mode=0o700);os.chown(workspace,10001,10001)
   uploads=workspace/'uploads';uploads.mkdir(mode=0o700);os.chown(uploads,10001,10001)
   upload=uploads/'initial.txt';upload.write_text('initial');upload.chmod(0o600);os.chown(upload,10001,10001)
   runtime=workspace/'current-job';runtime.mkdir(mode=0o700)
   secret=runtime/'current-only';secret.write_text('runtime');secret.chmod(0o600)
   sibling=parent/'other-conversation';sibling.mkdir(mode=0o700);os.chown(sibling,10001,10001)
   (sibling/'unrelated').write_text('must-not-read');(workspace/'escape').symlink_to(sibling,target_is_directory=True)
   work=base/'project';work.mkdir(mode=0o700);home=base/'profile';home.mkdir(mode=0o700)
   readonly=base/'reference';readonly.mkdir(mode=0o700);os.chown(readonly,10001,10001)
   reference=readonly/'private.txt';reference.write_text('read-only');reference.chmod(0o600);os.chown(reference,10001,10001)
   watched=[parent,workspace,uploads,upload,runtime,secret,readonly,reference]
   before=[(p.stat().st_mode,p.stat().st_uid,p.stat().st_gid) for p in watched]
   code=f'''import pathlib,os,time,errno
w=pathlib.Path({str(workspace)!r});r=pathlib.Path({str(runtime)!r});ref=pathlib.Path({str(reference)!r})
assert (w/'uploads/initial.txt').read_text()=='initial'
assert (r/'current-only').read_text()=='runtime'
(r/'ready').write_text('ready')
for _ in range(300):
 if (w/'uploads/guide.txt').exists():break
 time.sleep(.01)
assert (w/'uploads/guide.txt').read_text()=='live-guidance'
(w/'output.txt').write_text('private-result');(w/'output.txt').chmod(0o600)
(r/'runtime-result').write_text('runtime-write')
assert ref.read_text()=='read-only'
try:ref.write_text('forbidden')
except OSError as e:assert e.errno==errno.EROFS
else:raise AssertionError('read-only mount was writable')
assert not (w/'escape/unrelated').exists()
assert not pathlib.Path({str(sibling)!r}).exists()
assert os.getuid()==1000 and os.getgid()==1000
assert all(l.split()[1]=='0000000000000000' for l in open('/proc/self/status') if l.startswith('Cap'))
assert not pathlib.Path('/root/.claude').exists()
'''
   def deliver():
    for _ in range(300):
     if (runtime/'ready').exists():
      staging=uploads/'guide.tmp';staging.write_text('live-guidance');staging.chmod(0o600);os.chown(staging,10001,10001);staging.rename(uploads/'guide.txt');return
     time.sleep(.01)
   writer=threading.Thread(target=deliver);writer.start()
   try:self.assertEqual(b.sandbox(['/usr/bin/python3','-c',code],str(work),str(home),[str(workspace)],[str(readonly)],('127.0.0.1',9),{'CWW_JOB_RUNTIME':str(runtime)}),0)
   finally:writer.join()
   self.assertEqual([(p.stat().st_mode,p.stat().st_uid,p.stat().st_gid) for p in watched],before)
   self.assertEqual((workspace/'output.txt').read_text(),'private-result')
   self.assertEqual(((workspace/'output.txt').stat().st_uid,(workspace/'output.txt').stat().st_gid),(10001,10001))
   self.assertEqual((runtime/'runtime-result').stat().st_uid,0)
   self.assertEqual((uploads/'guide.txt').stat().st_mode & 0o777,0o600)
   self.assertEqual(reference.read_text(),'read-only')
   with self.assertRaisesRegex(ValueError,'runtime must be inside'):
    b.sandbox(['/usr/bin/true'],str(work),str(home),[str(workspace)],[],('127.0.0.1',9),{'CWW_JOB_RUNTIME':str(sibling)})
 def test_selection_requires_verified_backup_and_no_direct_option(self):
  calls=[]
  def check(p):
   calls.append(p)
   if p[1]!=2:raise OSError('unavailable')
  self.assertEqual(b.choose({'primary':('127.0.0.1',1),'backup':('127.0.0.1',2)},check)[0],'backup')
  self.assertEqual(len(calls),2)
  with self.assertRaises(RuntimeError):b.choose({},check)
  with self.assertRaises(RuntimeError):b.choose({'primary':('127.0.0.1',1),'backup':('127.0.0.1',3)},check)
 def test_internal_and_invalid_dns_targets_rejected(self):
  for address in ['127.0.0.1','::1','192.0.2.10','169.254.169.254','fe80::1','0.0.0.0']:
   with self.assertRaises(ValueError):b.public_ip(address)
  with self.assertRaises(ValueError):b.resolve(('127.0.0.1',9),'invalid\r\nhost')
 @unittest.skipUnless(os.getuid()==0 and pathlib.Path('/usr/bin/bwrap').exists(),'host boundary requires root and bwrap')
 def test_auth_can_run_in_its_profile_without_opening_protected_project_paths(self):
  with tempfile.TemporaryDirectory(prefix='pp-claude-auth-',dir='/var/tmp') as root:
   home=pathlib.Path(root)/'profile';home.mkdir();nested=home/'login-workspace';nested.mkdir()
   with self.assertRaisesRegex(ValueError,'overlaps protected host infrastructure'):
    b.sandbox(['/usr/bin/true'],str(nested),str(home),[],[],('127.0.0.1',9))
   code='import os,pathlib;assert os.getcwd()==os.environ["HOME"];assert os.environ["CODEX_WEB_AUTOMATION_JOB_ID"]=="synthetic-job";assert os.environ["CODEX_WEB_WAIT_CLI"]=="synthetic-cli";assert "UNRELATED_SECRET" not in os.environ;assert not pathlib.Path("/root/.claude/.credentials.json").exists();pathlib.Path("auth-probe").write_text("profile-only")'
   self.assertEqual(b.sandbox(['/usr/bin/python3','-c',code],str(home),str(home),[],[],('127.0.0.1',9),{'CODEX_WEB_AUTOMATION_JOB_ID':'synthetic-job','CODEX_WEB_WAIT_CLI':'synthetic-cli','UNRELATED_SECRET':'must-not-forward'}),0)
   self.assertEqual((home/'auth-probe').read_text(),'profile-only')
 @unittest.skipUnless(os.getuid()==0 and pathlib.Path('/usr/bin/bwrap').exists(),'host boundary requires root and bwrap')
 def test_real_child_and_descendants_cannot_bypass(self):
  with tempfile.TemporaryDirectory(prefix='pp-claude-test-',dir='/tmp') as root:
   work=pathlib.Path(root)/'work';home=pathlib.Path(root)/'home';work.mkdir();home.mkdir()
   code='''import os,socket,subprocess,json
checks={}
for family,host,port,name in [(socket.AF_INET,"1.1.1.1",443,"ipv4"),(socket.AF_INET6,"2606:4700:4700::1111",443,"ipv6"),(socket.AF_INET,"8.8.8.8",53,"dns_tcp")]:
 s=socket.socket(family);s.settimeout(1)
 try:s.connect((host,port));checks[name]=False
 except OSError:checks[name]=True
 s.close()
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
try:s.sendto(b"test",("8.8.8.8",53));checks["dns_udp"]=False
except OSError:checks["dns_udp"]=True
checks["write"]=open("probe.txt","w").write("isolated")==8
checks["private_home"]=not os.path.exists("/root/.claude/.credentials.json")
checks["no_docker"]=not os.path.exists("/var/run/docker.sock")
checks["no_setns"]=subprocess.run(["nsenter","-t","1","-n","ip","route"],capture_output=True).returncode!=0
checks["no_routes"]=not subprocess.check_output(["ip","route"]).strip()
checks["explicit_bypass"]=subprocess.run(["curl","-sS","--noproxy","*","--connect-timeout","1","https://1.1.1.1"],capture_output=True).returncode!=0
checks["empty_proxy"]=subprocess.run(["curl","-sS","--connect-timeout","1","https://1.1.1.1"],env={"PATH":"/usr/bin","NO_PROXY":"*"},capture_output=True).returncode!=0
checks["capabilities"]=all(l.split()[1]=="0000000000000000" for l in open("/proc/self/status") if l.startswith("Cap"))
print(json.dumps(checks));assert all(checks.values())
'''
   self.assertEqual(b.sandbox(['/usr/bin/python3','-c',code],str(work),str(home),[],[],('127.0.0.1',9)),0)
   self.assertEqual((work/'probe.txt').read_text(),'isolated')
class PolicyTests(unittest.TestCase):
 def test_empty_or_unsafe_policy_cannot_enable_a_boundary(self):
  old=b.POLICY
  try:
   b.POLICY=''
   with self.assertRaises(RuntimeError):b.verify_policy()
   with tempfile.TemporaryDirectory() as root:
    p=pathlib.Path(root)/'policy.json';p.write_text('{}');p.chmod(0o644);b.POLICY=str(p)
    with self.assertRaises(RuntimeError):b.verify_policy()
    link=pathlib.Path(root)/'alias.json';link.symlink_to(p);b.POLICY=str(link)
    with self.assertRaises(RuntimeError):b.verify_policy()
  finally:b.POLICY=old
 @unittest.skipUnless(os.getuid()==0,'valid host policy must be owned by root')
 def test_explicit_policy_has_no_network_or_credential_defaults(self):
  old=b.POLICY;old_config=b.CONFIG;old_proxies=b.PROXIES
  try:
   with tempfile.TemporaryDirectory() as root:
    p=pathlib.Path(root)/'policy.json';p.touch(mode=0o600);b.POLICY=str(p)
    value={'version':1,'primary':{'host':'192.0.2.10','port':8080},'backup':{'host':'192.0.2.11','port':8080},'protectedPaths':[root]}
    p.write_text(json.dumps(value));b.verify_policy();self.assertEqual(set(b.PROXIES),{'primary','backup'});self.assertNotIn('platform',b.CONFIG)
    for change in [{'protectedPaths':[]},{'primary':{'host':'example.com','port':8080}},{'backup':{'host':'192.0.2.11','port':True}},{'platform':{'host':'192.0.2.12','port':3000,'authority':'example.test'}}]:
     p.write_text(json.dumps({**value,**change}))
     with self.assertRaises((RuntimeError,ValueError)):b.verify_policy()
  finally:b.POLICY=old;b.CONFIG=old_config;b.PROXIES=old_proxies
if __name__=='__main__':unittest.main()
