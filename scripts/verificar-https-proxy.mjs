import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {request as upstream} from 'node:http';
import {createServer, request} from 'node:https';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const password = process.env.IMOVEIS_ADMIN_PASSWORD;
assert(password, 'Configure IMOVEIS_ADMIN_PASSWORD.');
const backend = new URL(process.env.IMOVEIS_PROXY_BACKEND ?? 'http://127.0.0.1:5102');
const dir = await mkdtemp(join(tmpdir(),'imoveis-proxy-'));
let server;
try {
  const keyPath = join(dir,'key.pem'), certPath = join(dir,'cert.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-noenc','-days','1',
    '-keyout',keyPath,'-out',certPath,'-subj','/CN=imoveis-ci.test',
    '-addext','subjectAltName=DNS:imoveis-ci.test,DNS:outra-ci.test'],{stdio:'ignore'});
  const [key,cert] = await Promise.all([readFile(keyPath),readFile(certPath)]);
  server = createServer({key,cert},(incoming,response) => {
    const headers = {...incoming.headers,'x-forwarded-proto':'https'};
    delete headers['x-forwarded-host'];
    const req = upstream(new URL(incoming.url,backend),{method:incoming.method,headers},result => {
      response.writeHead(result.statusCode,result.headers);
      result.pipe(response);
    });
    req.on('error',() => response.writeHead(502).end());
    incoming.pipe(req);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  function call(host,path,method='GET',data,extra={}) {
    const body = data ? Buffer.from(JSON.stringify(data)) : undefined;
    const headers = {host,...extra};
    if (body) {
      headers['Content-Type']='application/json';
      headers['Content-Length']=body.length;
      headers['X-Imoveis-Action']='1';
    }
    return new Promise((resolve,reject)=>{
      const req = request({hostname:'127.0.0.1',servername:'imoveis-ci.test',port:server.address().port,
        ca:cert,path,method,headers},res=>{
        res.resume();
        res.on('end',()=>resolve({status:res.statusCode,headers:res.headers}));
      });
      req.on('error',reject);
      req.end(body);
    });
  }
  assert.equal((await call('imoveis-ci.test','/health')).status,200);
  assert.equal((await call('desconhecido-ci.test','/health')).status,421);
  const login = await call('imoveis-ci.test','/api/admin/login','POST',{username:'admin',password});
  assert.equal(login.status,204);
  const [raw] = login.headers['set-cookie'];
  assert.match(raw,/; secure(?:;|$)/i);
  assert.match(raw,/; httponly(?:;|$)/i);
  assert.match(raw,/; samesite=strict(?:;|$)/i);
  const cookie = raw.split(';')[0];
  assert.equal((await call('imoveis-ci.test','/api/admin/session','GET',null,{cookie})).status,200);
  assert.equal((await call('outra-ci.test','/api/admin/session','GET',null,{cookie})).status,401);
  console.log('Produção atrás de proxy TLS: certificado validado, cookie seguro e isolamento por hostname.');
} finally {
  if (server) server.close();
  await rm(dir,{recursive:true,force:true});
}
