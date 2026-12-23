"""Compare the installed packages against an isolated loopback fixture."""
import json, os, sys, tempfile, threading, subprocess
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import pexpect

requests = []
class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        self.reply(200, {'latest':'0.6.45','min':'0.6.28','default_model':'particle'})
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get('content-length', 0))) or b'{}')
        requests.append((self.path, body, {k:v for k,v in self.headers.items() if k.lower() in ('authorization','content-type','x-client-version')}))
        self.reply(403, {'code':'guest_unavailable','reason':'disabled','message':'Guest access disabled'})
    def reply(self, status, data):
        self.send_response(status)
        self.send_header('Content-Type','application/json')
        self.end_headers()
        self.wfile.write(json.dumps(data).encode())

server = HTTPServer(('127.0.0.1',0), Fixture)
threading.Thread(target=server.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory() as home:
    env = dict(PATH=os.environ['PATH'], HOME=home, TERM='xterm', LANG='en_US.UTF-8', FREEPI_BASE_URL=f'http://127.0.0.1:{server.server_port}')
    cli = Path('node_modules/free-pi-cli/dist/index.js').resolve()
    child = pexpect.spawn('node',[str(cli)],env=env,cwd=home,encoding='utf8',timeout=12)
    try:
        child.expect_exact('Accept?')
        child.sendline('y')
        child.expect(pexpect.EOF)
    finally:
        child.close(force=True)
    print('CLI:', [x[0] for x in requests])
    original = [x for x in requests if x[0]=='/auth/guest']
    assert len(original) == 1
    assert any(path == '/auth/connect/start' for path, _, _ in requests)
    requests.clear()
    subprocess.run(['node','--input-type=module','-e', '''import TinyPi from 'tiny-pi';
    try { await new TinyPi().auth.guest({consentVersion:'4'}); process.exitCode=1; }
    catch(e) { if(e.status!==403 || e.reason!=='disabled') throw e; }'''],env=env,check=True)
    assert original == requests, (original, requests)
    print('Guest request matches:', requests)
