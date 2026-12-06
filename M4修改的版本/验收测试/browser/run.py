import http.server, threading, subprocess, tempfile, queue, json, os
from pathlib import Path
stage=Path(__file__).parent
root=Path(os.environ.get('KAFU_TEST_ROOT',stage.parents[2]))
names={'check':'需核对','review':'待审核'}
def source(folder):
 return root/folder if (root/folder).is_dir() else root/names[folder]
result=queue.Queue()
class Handler(http.server.SimpleHTTPRequestHandler):
 def translate_path(self,path):
  path=path.split('?')[0]
  if path.startswith('/vendor/'):
   base=source('check')/'vendor';relative=path[len('/vendor/'):]
  elif path.startswith('/sources/'):
   folder,relative=path[len('/sources/'):].split('/',1);base=source(folder)
  else:base=stage;relative=path.lstrip('/')
  target=(base/relative).resolve()
  if not target.is_relative_to(base.resolve()):return str(stage/'missing')
  return str(target)
 def log_message(self,*args):pass
 def do_POST(self):
  data=self.rfile.read(int(self.headers.get('Content-Length','0')))
  result.put(data);self.send_response(200);self.end_headers()
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
threading.Thread(target=server.serve_forever,daemon=True).start()
output=Path(tempfile.mkdtemp(prefix='kafu-browser-test-',dir='/tmp'))
with (output/'chrome.log').open('w') as out:
 process=subprocess.Popen(['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','--headless=new','--no-first-run','--disable-background-networking','--disable-sync','--disable-extensions','--user-data-dir='+str(output/'profile'),'http://127.0.0.1:'+str(server.server_port)+'/bench.html'],stdout=out,stderr=out)
 try:
  data=result.get(timeout=150);(output/'results.json').write_bytes(data);rows=json.loads(data)
  assert isinstance(rows,list) and len(rows)==7,rows
  for row in rows:
   assert row['error'] is None and len(row['opens'])==row['expected'] and len(row['posts'])==row['expected'] and row['ocrCalls']==row['expected'],row
   assert all(p['accepted'] for p in row['posts']),row
   assert sum(r['phase']=='confirmed' for r in row['records'])==row['expected'],row
  print('PASS 7 native-browser scenarios, real local OCR, one submission per order; results:',output/'results.json')
 finally:
  process.terminate()
  try:process.wait(timeout=5)
  except subprocess.TimeoutExpired:process.kill()
  server.shutdown()
