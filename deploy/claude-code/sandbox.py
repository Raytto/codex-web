#!/usr/bin/python3
"""Fail-closed Claude process boundary. No external interface exists in the child.

The only network capability is an HTTP broker via a private Unix socket. DNS
for business destinations is certificate-verified DoH through the verified Japan
proxy. The broker never uses getaddrinfo or a direct public socket.
"""
import argparse, contextlib, ctypes, re, http.client, http.server, ipaddress, json, os, pathlib, select, signal, socket, socketserver, ssl, subprocess, sys, tempfile, threading, time, urllib.parse

POLICY = os.environ.get('CODEX_WEB_CLAUDE_POLICY', '')
PROXIES = {}
CONFIG = {}
TLS = ssl.create_default_context()

def public_ip(value):
    address = ipaddress.ip_address(value)
    if not address.is_global: raise ValueError('Non-public destinations are not permitted')
    return str(address)

def tunnel(proxy, host, port, timeout=10):
    # proxy is an administrator-validated numeric address, never a hostname.
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.settimeout(timeout)
    try:
        sock.connect(proxy)
        authority = ('[' + host + ']' if ':' in host else host) + ':' + str(port)
        sock.sendall(('CONNECT ' + authority + ' HTTP/1.1\r\nHost: ' + authority + '\r\n\r\n').encode('ascii'))
        data = bytearray()
        while not data.endswith(b'\r\n\r\n'):
            chunk = sock.recv(1)
            if not chunk or len(data) > 16384: raise OSError('Invalid upstream proxy response')
            data.extend(chunk)
        if data.split(b'\r\n', 1)[0].split()[1] != b'200': raise OSError('Upstream proxy refused CONNECT')
        return sock
    except BaseException:
        sock.close(); raise

def https(proxy, host, ip, path, headers=None):
    raw = tunnel(proxy, ip, 443)
    try:
        with TLS.wrap_socket(raw, server_hostname=host) as secure:
            request = 'GET ' + path + ' HTTP/1.1\r\nHost: ' + host + '\r\nConnection: close\r\n'
            for key, val in (headers or {}).items(): request += key + ': ' + val + '\r\n'
            secure.sendall((request+'\r\n').encode('ascii'))
            response = http.client.HTTPResponse(secure); response.begin()
            return response.status, response.read(1024*1024)
    finally: raw.close()

def resolve(proxy, host):
    try: return public_ip(host)
    except ValueError:
        try: ipaddress.ip_address(host)
        except ValueError: pass
        else: raise
    if not host or len(host)>253 or any(c not in 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-' for c in host): raise ValueError('Invalid hostname')
    status, body = https(proxy, 'cloudflare-dns.com', '1.1.1.1', '/dns-query?name='+urllib.parse.quote(host)+'&type=A', {'Accept':'application/dns-json'})
    if status != 200: raise OSError('Proxy DNS unavailable')
    data=json.loads(body)
    for answer in data.get('Answer',[]):
        if answer.get('type')==1: return public_ip(answer['data'])
    raise OSError('Proxy DNS has no public address')

def probe(proxy):
    address=resolve(proxy,'api.anthropic.com')
    status,_=https(proxy,'api.anthropic.com',address,'/v1/models', {'anthropic-version':'2023-06-01'})
    if status not in (200,401): raise OSError('Claude HTTPS unavailable')
    status,body=https(proxy,'one.one.one.one','1.1.1.1','/cdn-cgi/trace')
    if status!=200 or b'\nloc=JP\n' not in b'\n'+body+b'\n':raise OSError('Japan egress country is not verified')

def choose(proxies=None, check=probe):
    if proxies is None: proxies=PROXIES
    if set(proxies) != {'primary','backup'}: raise RuntimeError('Both Japan proxies must be configured')
    for lane in ('primary','backup'):
        try: check(proxies[lane]); return lane,proxies[lane]
        except (OSError,ValueError): pass
    raise RuntimeError('Claude Code 两条日本出口均不可用；已阻断，未直连。')

def verify_policy():
    global PROXIES, CONFIG
    if not POLICY or not os.path.isabs(POLICY): raise RuntimeError('Claude policy is not configured')
    st=os.stat(POLICY, follow_symlinks=False)
    import stat
    if not stat.S_ISREG(st.st_mode) or st.st_uid!=0 or st.st_mode & 0o077: raise RuntimeError('Unsafe Claude policy')
    data=json.loads(pathlib.Path(POLICY).read_text())
    if data.get('version')!=1: raise RuntimeError('Unsupported Claude policy')
    proxies={}
    for lane in ('primary','backup'):
        value=data.get(lane)
        if not isinstance(value,dict) or not isinstance(value.get('port'),int) or isinstance(value['port'],bool) or not 1<=value['port']<=65535: raise RuntimeError('Both proxy ports are required')
        address=ipaddress.ip_address(value.get('host',''))
        if address.version!=4: raise RuntimeError('Numeric IPv4 proxy address required')
        proxies[lane]=(str(address),value['port'])
    protected=data.get('protectedPaths')
    if not isinstance(protected,list) or not protected or any(not isinstance(p,str) or not os.path.isabs(p) or os.path.realpath(p)!=p or p=='/' for p in protected): raise RuntimeError('Explicit protected host paths required')
    platform=data.get('platform')
    if platform is not None:
        if not isinstance(platform,dict) or platform.get('host')!='127.0.0.1' or not isinstance(platform.get('port'),int) or not 1<=platform['port']<=65535: raise RuntimeError('Invalid loopback platform destination')
        if not re.fullmatch(r'[A-Za-z0-9.-]+(?::[0-9]+)?',platform.get('authority','')):raise RuntimeError('Invalid platform authority')
    CONFIG=data; PROXIES=proxies

def pipe(a,b):
    a.settimeout(None);b.settimeout(None)
    while True:
        ready,_,_=select.select([a,b],[],[],300)
        if not ready: return
        for source in ready:
            chunk=source.recv(65536)
            if not chunk:return
            (b if source is a else a).sendall(chunk)

class Broker(socketserver.StreamRequestHandler):
    rbufsize=0
    def handle(self):
        upstream=None
        try:
            self.connection.settimeout(15)
            line=self.rfile.readline(8193)
            if len(line)>8192: return
            method,target,version=line.decode('ascii').strip().split(' ')
            headers=[]; size=0
            while True:
                h=self.rfile.readline(8193); size+=len(h)
                if not h or h==b'\r\n':break
                if size>32768:raise ValueError('Headers too large')
                headers.append(h)
            parsed=urllib.parse.urlsplit('//'+target if method=='CONNECT' else target)
            port=parsed.port or (443 if method=='CONNECT' else 80)
            if port not in (80,443) or parsed.username or parsed.password:raise ValueError('HTTP(S) port required')
            if method!='CONNECT' and (parsed.scheme!='http' or method not in ('GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS')):raise ValueError('Invalid HTTP proxy request')
            address=resolve(self.server.proxy,parsed.hostname)
            upstream=tunnel(self.server.proxy,address,port)
            if method=='CONNECT':self.connection.sendall(b'HTTP/1.1 200 Connection established\r\n\r\n')
            else:
                # No proxy headers or attacker-supplied Host reach the upstream.
                safe=[h for h in headers if h.split(b':',1)[0].lower() not in (b'host',b'proxy-authorization',b'proxy-connection',b'connection')]
                request_path=parsed.path or '/'
                if parsed.query:request_path+='?'+parsed.query
                upstream.sendall((method+' '+request_path+' HTTP/1.1\r\nHost: '+parsed.netloc+'\r\nConnection: close\r\n').encode('ascii')+b''.join(safe)+b'\r\n')
            pipe(self.connection,upstream)
        except Exception:
            with contextlib.suppress(Exception): self.connection.sendall(b'HTTP/1.1 502 Japan egress unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
        finally:
            if upstream:upstream.close()

class Automation(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        config=self.server.config
        prefix='/api/automation/jobs/'+config['jobId']+'/'
        suffix=self.path[len(prefix):] if self.path.startswith(prefix) else ''
        if not re.fullmatch(r'(workflow|wake-plans(?:/[a-f0-9-]{36}/cancel)?|transfers(?:/(?:nodes|[a-f0-9-]{36}(?:/cancel)?))?|storage|judgments|opportunities)',suffix) or self.headers.get('Authorization')!='Bearer '+config['token']:
            self.send_error(403);return
        size=int(self.headers.get('Content-Length','0'))
        if size<0 or size>1048576:self.send_error(413);return
        # Fixed local platform IPC; neither URL nor destination is tool supplied.
        ns=os.open('/proc/1/ns/net',os.O_RDONLY)
        try:os.setns(ns,0)
        finally:os.close(ns)
        platform=CONFIG.get('platform')
        if not platform: self.send_error(503); return
        conn=http.client.HTTPConnection(platform['host'],platform['port'],timeout=30)
        try:
            conn.request(self.command,self.path,self.rfile.read(size),{'Authorization':'Bearer '+config['token'],'Content-Type':'application/json','Host':platform['authority']})
            response=conn.getresponse();body=response.read(1048577)
            if len(body)>1048576:raise ValueError('Platform response too large')
            self.send_response(response.status);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
        except Exception:self.send_error(502)
        finally:conn.close()
    do_GET=do_POST
    def log_message(self,*args):pass

class AutomationServer(socketserver.ThreadingMixIn,socketserver.UnixStreamServer):
    daemon_threads=True

class Server(socketserver.ThreadingUnixStreamServer):
    daemon_threads=True

class Forward(socketserver.BaseRequestHandler):
    def handle(self):
        with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as peer:
            peer.connect(self.server.destination);pipe(self.request,peer)

class TCP(socketserver.ThreadingTCPServer):
    daemon_threads=True
    allow_reuse_address=True

def inner(sock,command):
    server=TCP(('127.0.0.1',18080),Forward);server.destination=sock
    threading.Thread(target=server.serve_forever,daemon=True).start()
    automation=None
    if os.path.exists(sock+'.automation'):
        automation=TCP(('127.0.0.1',18081),Forward);automation.destination=sock+'.automation'
        threading.Thread(target=automation.serve_forever,daemon=True).start()
    child=subprocess.Popen(command,stdin=sys.stdin,stdout=sys.stdout,stderr=sys.stderr)
    def stop(*_):
        with contextlib.suppress(ProcessLookupError):child.terminate()
    signal.signal(signal.SIGTERM,stop);signal.signal(signal.SIGINT,stop)
    try:return child.wait()
    finally:
        server.shutdown();server.server_close()
        if automation:automation.shutdown();automation.server_close()

def prepare_mounts(mounts,command):
    # Runs in a NEW private mount namespace, before dropping supervisor access.
    # bwrap canonicalizes --bind-fd paths and would traverse private ancestors
    # again. These pinned bind views avoid that traversal without changing them.
    if os.getuid()!=0:raise RuntimeError('Claude mount preparation requires supervisor')
    libc=ctypes.CDLL(None,use_errno=True)
    libc.mount.argtypes=[ctypes.c_char_p,ctypes.c_char_p,ctypes.c_char_p,ctypes.c_ulong,ctypes.c_void_p]
    for fd,destination in mounts:
        # An inherited O_PATH refers to the parent mount namespace. Reopen the
        # same inode here; Linux refuses binding a mount owned by another ns.
        local=os.open(os.readlink(f'/proc/self/fd/{fd}'),os.O_PATH|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:
            original,current=os.fstat(fd),os.fstat(local)
            if (original.st_dev,original.st_ino,original.st_uid,original.st_gid)!=(current.st_dev,current.st_ino,current.st_uid,current.st_gid):raise ValueError('Claude mount identity changed')
            if current.st_uid:
                # Private web uploads (0700/0600) must remain private on disk.
                # This mount alone maps their owner to the supervisor identity,
                # which bwrap subsequently maps to unprivileged uid 1000. The
                # util-linux flags describe the backing user namespace: source
                # uid -> 0, with the source group unchanged. Writes map back to
                # the web owner; neither chmod/chown nor DAC capabilities help
                # the child. Unsupported idmapped mounts fail closed.
                result=subprocess.run(['/usr/bin/mount','--no-mtab','--no-canonicalize','--bind',
                    '--map-users',f'{current.st_uid}:0:1','--map-groups',f'{current.st_gid}:{current.st_gid}:1',
                    f'/proc/self/fd/{local}',destination],pass_fds=(local,),capture_output=True)
                if result.returncode:raise RuntimeError('Claude private workspace idmapped mount unavailable')
            elif libc.mount(f'/proc/self/fd/{local}'.encode(),destination.encode(),None,4096,None)!=0:
                raise OSError(ctypes.get_errno(),'Claude authorized mount preparation failed')
        finally:os.close(local)
        os.close(fd)
    os.execv(command[0],command)

def sandbox(command,cwd,profile,writable,readonly,proxy,env=None,skills_root=None):
    if os.getuid()!=0:raise RuntimeError('Claude launcher requires host supervisor')
    for p in [cwd,profile,*writable,*readonly]:
        if not os.path.isabs(p) or os.path.realpath(p)!=p or not os.path.isdir(p) or p in ('/','/run','/proc','/dev','/etc','/root'):raise ValueError('Unsafe Claude mount')
    protected=['/usr','/etc','/sys','/proc','/run','/dev','/root','/var',*CONFIG.get('protectedPaths',[])]
    for writable_path in [cwd,*writable]:
        if writable_path==profile:continue
        if any(writable_path==p or writable_path.startswith(p+'/') or p.startswith(writable_path+'/') for p in protected):raise ValueError('Claude project overlaps protected host infrastructure')
    groups={os.stat(p).st_gid for p in writable}
    if len(groups)>1:raise ValueError('Claude writable roots have incompatible groups')
    shared_gid=next(iter(groups),os.getgid())
    runtime=(env or {}).get('CWW_JOB_RUNTIME')
    if runtime and (not os.path.isdir(runtime) or os.path.realpath(runtime)!=runtime or not any(runtime.startswith(p+'/') for p in writable)):
        raise ValueError('Claude runtime must be inside an authorized writable root')
    with tempfile.TemporaryDirectory(prefix='pp-claude-', dir='/tmp') as relay, contextlib.ExitStack() as cleanup:
        sock=relay+'/proxy.sock';server=Server(sock,Broker);server.proxy=proxy
        threading.Thread(target=server.serve_forever,daemon=True).start()
        cleanup.callback(server.server_close);cleanup.callback(server.shutdown)
        automation=None
        if env and env.get('CODEX_WEB_AUTOMATION_TOKEN') and env.get('CODEX_WEB_AUTOMATION_JOB_ID'):
            automation=AutomationServer(sock+'.automation',Automation)
            automation.config={'token':env['CODEX_WEB_AUTOMATION_TOKEN'],'jobId':env['CODEX_WEB_AUTOMATION_JOB_ID']}
            threading.Thread(target=automation.serve_forever,daemon=True).start()
            cleanup.callback(automation.server_close);cleanup.callback(automation.shutdown)
        # Host conversations are web-owned 0770 beneath private 0700 parents.
        # Pin only the authorized directories while the supervisor can traverse
        # those parents; never chmod/chown a tenant tree to make it reachable.
        args=['/usr/bin/unshare','--user','--map-user=1000',f'--map-groups=1000:{shared_gid}:1','--setgid=1000','/usr/bin/bwrap','--unshare-all','--die-with-parent','--new-session','--cap-drop','ALL']
        for p in ['/usr','/bin','/sbin','/lib','/lib64']:
            if os.path.exists(p):args+=['--ro-bind',p,p]
        for p in ['/etc/ssl','/etc/ca-certificates','/etc/passwd','/etc/group','/etc/nsswitch.conf']:
            if os.path.exists(p):args+=['--ro-bind',p,p]
        args+=['--proc','/proc','--dev','/dev','--tmpfs','/tmp','--tmpfs','/run','--dir','/etc','--ro-bind','/dev/null','/etc/resolv.conf']
        pinned=[];mounts=[]
        def close_pinned():
            while pinned:os.close(pinned.pop())
        cleanup.callback(close_pinned)
        def bind_directory(source,destination,read_only=False):
            fd=os.open(source,os.O_PATH|os.O_DIRECTORY|os.O_NOFOLLOW)
            pinned.append(fd)
            if os.readlink(f'/proc/self/fd/{fd}')!=source:raise ValueError('Claude mount changed during setup')
            staged=relay+'/mount-'+str(len(pinned));os.mkdir(staged,0o700)
            mounts.append((fd,staged))
            args.extend(['--ro-bind' if read_only else '--bind',staged,destination])
        for p in sorted(set(readonly)):bind_directory(p,p,True)
        for p in sorted(set([cwd,profile,*writable])):bind_directory(p,p)
        # The current Job runtime is freshly created by the host supervisor.
        # Pin it separately so private root-owned runtime files remain usable
        # inside a web-owned conversation's idmapped view. No sibling Job or
        # tenant is added, and the host's directory metadata is unchanged.
        if runtime:bind_directory(runtime,runtime)
        if skills_root:
            if skills_root not in readonly:raise ValueError('Skill source must be read-only')
            bind_directory(skills_root,profile+'/.claude/skills',True)
        args+=['--ro-bind',relay,relay,'--ro-bind',os.path.realpath(__file__),'/run/claude-sandbox.py','--chdir',cwd,'/usr/bin/python3','/run/claude-sandbox.py','--inner',sock,'--',*command]
        clean={'PATH':'/usr/local/bin:/usr/bin:/bin','LANG':'C.UTF-8','HOME':profile,'CLAUDE_CONFIG_DIR':profile+'/.claude','DISABLE_AUTOUPDATER':'1','CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC':'1','DISABLE_TELEMETRY':'1','DISABLE_ERROR_REPORTING':'1',
               # Platform Jobs own execution lifetime and durable waits. Native detached
               # tasks/cron need a separate lifecycle adapter before they can be enabled.
               'CLAUDE_CODE_DISABLE_BACKGROUND_TASKS':'1','CLAUDE_CODE_DISABLE_CRON':'1','CLAUDE_CODE_STARTUP_FAILURE_RESULTS':'1'}
        for key,val in (env or {}).items():
            if key in ('CWW_WORKSPACE_ROOT','CWW_UPLOADS_DIR','CWW_OUTPUTS_DIR','CWW_JOB_RUNTIME','CODEX_WEB_AUTOMATION_BASE_URL','CODEX_WEB_AUTOMATION_TOKEN','CODEX_WEB_AUTOMATION_JOB_ID','CODEX_WEB_AUTOMATION_RECEIPT_DIR','CODEX_WEB_WAIT_CLI','PPAGENT_WORKFLOW_CLI','CODEX_WEB_STORAGE_CLI','CODEX_WEB_JUDGMENT_CLI','CODEX_WEB_OPPORTUNITY_CLI','TERM','COLORTERM'):clean[key]=val
        for key in ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy']:clean[key]='http://127.0.0.1:18080'
        clean['NO_PROXY']=clean['no_proxy']='127.0.0.1'
        if automation:clean['CODEX_WEB_AUTOMATION_BASE_URL']='http://127.0.0.1:18081'
        prepared=['/usr/bin/unshare','--mount','--propagation','private','/usr/bin/python3',os.path.realpath(__file__),'--prepare-mounts',json.dumps(mounts),'--',*args]
        try:child=subprocess.Popen(prepared,env=clean,pass_fds=tuple(pinned))
        finally:close_pinned()
        def stop(*_):
            with contextlib.suppress(ProcessLookupError):child.terminate()
        previous=signal.signal(signal.SIGTERM,stop)
        try:return child.wait()
        finally:
            signal.signal(signal.SIGTERM,previous)
            if child.poll() is None:child.kill();child.wait()

def main():
    p=argparse.ArgumentParser();p.add_argument('--inner');p.add_argument('--spec');p.add_argument('--prepare-mounts');p.add_argument('command',nargs=argparse.REMAINDER);a=p.parse_args()
    command=a.command[1:] if a.command[:1]==['--'] else a.command
    if a.inner:return inner(a.inner,command)
    if a.prepare_mounts:return prepare_mounts(json.loads(a.prepare_mounts),command)
    verify_policy()
    spec=json.loads(pathlib.Path(a.spec).read_text())
    lane,proxy=choose()
    print('Claude Code egress: '+lane,file=sys.stderr,flush=True)
    return sandbox(command,spec['cwd'],spec['profile'],spec.get('writable',[]),spec.get('readonly',[]),proxy,os.environ,spec.get('skillsRoot'))
if __name__=='__main__':
    try:sys.exit(main())
    except Exception as e:
        print('Claude Code boundary refused: '+str(e),file=sys.stderr);sys.exit(78)
