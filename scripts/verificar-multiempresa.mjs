import {createHmac, randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {createServer, request} from 'node:http';
import {writeFile} from 'node:fs/promises';

const base = process.env.IMOVEIS_URL ?? 'http://127.0.0.1:5100';
const password = process.env.IMOVEIS_ADMIN_PASSWORD;
assert(password, 'Configure IMOVEIS_ADMIN_PASSWORD.');

const company = host => ({host, cookie:undefined});
const platformKey = process.env.IMOVEIS_PLATFORM_KEY;
assert(platformKey, 'Configure IMOVEIS_PLATFORM_KEY.');
const first = company('imoveis-ci.test');
const second = company('outra-ci.test');

async function call(tenant, path, status, method = 'GET', body, contentType = 'application/json') {
  const data = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
  const headers = {Host:tenant.host, 'X-Imoveis-Action':'1'};
  if (tenant.origin) headers.Origin = tenant.origin;
  if (tenant.platformKey) headers['X-Saas-Platform-Key'] = tenant.platformKey;
  if (tenant.signature) headers['X-Hub-Signature-256'] = tenant.signature;
  if (tenant.token) headers.Authorization = 'Bearer '+tenant.token;
  if (tenant.cookie) headers.Cookie = tenant.cookie;
  if (data) {
    headers['Content-Type'] = contentType;
    headers['Content-Length'] = data.length;
  }
  const response = await new Promise((resolve,reject) => {
    const req = request(new URL(path,base), {method,headers}, async res => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)});
      } catch (error) { reject(error); }
    });
    req.on('error',reject);
    req.end(data);
  });
  const message = tenant.host+' '+method+' '+path+' '+response.body.toString();
  if (Array.isArray(status)) assert(status.includes(response.status),message);
  else assert.equal(response.status,status,message);
  if (response.status === 429) return response;
  if (tenant.origin) {
    assert.equal(response.headers['access-control-allow-origin'], path.startsWith('/api/catalogo/') ? '*' : undefined);
    assert.equal(response.headers['access-control-allow-credentials'], undefined);
  }
  if (response.headers['set-cookie']) tenant.cookie = response.headers['set-cookie'][0].split(';')[0];
  return response.headers['content-type']?.includes('application/json')
    ? JSON.parse(response.body) : response.body;
}

const admin = '/api/admin';
const property = admin+'/imoveis';
const importPath = admin+'/importacoes';
const storefront = '/api/vitrine/configuracao';
const staff = admin+'/usuarios';
const crm = admin+'/crm/leads';
await call(company('nao-verificado-ci.test'),'/health',421);
await call(company('desconhecido-ci.test'),'/health',421);
await call(first,admin+'/login',204,'POST',{username:'admin',password});
await call({...second,cookie:first.cookie},admin+'/session',401);
await call(second,admin+'/login',204,'POST',{username:'admin',password});
const sync = admin+'/integracoes/sincronizacao';
const source = 'Fornecedor de teste '+randomUUID();
const {id:connectorId} = await call(first,sync,201,'POST',{name:source,kind:'json',minutes:1,enabled:true});
const connector = sync+'/'+connectorId;
const {key:connectorKey} = await call(first,connector+'/chave',200,'POST');
const inbound = '/integracoes/sincronizacao/'+connectorId+'/lotes';
const sender = {...company(first.host),token:connectorKey};
const incoming = {code:'SYNC-1',title:'Casa sincronizada',kind:'Casa',district:'Centro',city:'Cotia',price:520000,bedrooms:3,size:112};
const batch = {revision:1,properties:[incoming]};
await call({...company(second.host),token:connectorKey},inbound,401,'POST',batch);
await call(second,connector+'/chave',404,'POST');
assert(!(await call(second,sync,200)).some(item=>item.id===connectorId));
await call(sender,inbound,202,'POST',batch);
await call(sender,inbound,204,'POST',batch);
await call(sender,inbound,409,'POST',{...batch,properties:[]});
assert.equal((await call(first,property+'?q=SYNC-1',200)).length,0);
async function applySync(revision) {
  await call(first,connector+'/executar',204,'POST');
  for (let attempt=0;attempt<50;attempt++) {
    const item=(await call(first,sync,200)).find(source=>source.id===connectorId);
    if (item.appliedRevision===revision) return item.result;
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  assert.fail('A revisão de sincronização não foi aplicada.');
}
assert.equal((await applySync(1)).created,1);
const [synced] = await call(first,property+'?q=SYNC-1',200);
assert.equal(synced.data.status,'Rascunho');
assert.equal(synced.data.price,incoming.price);
await call(sender,inbound,202,'POST',{revision:2,properties:[{...incoming,price:540000}]});
assert.equal((await applySync(2)).updated,1);
const revised = await call(first,property+'/'+synced.id,200);
await call(first,property+'/'+synced.id,204,'PUT',{...revised.data,title:'Alterado no painel'});
await call(sender,inbound,202,'POST',{revision:3,properties:[{...incoming,price:560000}]});
assert.deepEqual((await applySync(3)).conflicts,['SYNC-1']);
const preserved = await call(first,property+'/'+synced.id,200);
assert.equal(preserved.data.title,'Alterado no painel');
assert.equal(preserved.data.price,540000);
await call(sender,inbound,202,'POST',{revision:4,properties:[]});
assert.equal((await applySync(4)).absent,1);
await call(first,property+'/'+synced.id,200);
await call(first,connector+'/chave',204,'DELETE');
await call(sender,inbound,401,'POST',{revision:5,properties:[]});
console.log('Sincronização: agendamento, replay, reconciliação, preservação e isolamento.');

const whatsapp = admin+'/integracoes/whatsapp';
const waConfig = {phoneId:'1000000001',graphVersion:'v25.0',templateName:'primeiro_contato',templateLanguage:'pt_BR',
  enabled:true,appSecret:'segredo-ficticio-whatsapp',accessToken:'token-ficticio-whatsapp',verifyToken:'verificacao-ficticia-whatsapp'};
const hook = '/integracoes/whatsapp/webhook';
await call(first,whatsapp,204,'PUT',waConfig);
const waPublic = await call(first,whatsapp,200);
assert.equal(waPublic.phoneId,waConfig.phoneId);
assert(!('appSecret' in waPublic) && !('accessToken' in waPublic) && !('verifyToken' in waPublic));
const challenge = '?hub.mode=subscribe&hub.verify_token='+waConfig.verifyToken+'&hub.challenge=integracao';
assert.equal(String(await call(company(first.host),hook+challenge,200)),'integracao');
await call(company(second.host),hook+challenge,404);
const waText = 'Mensagem fictícia de interesse';
const waPhone = '5511999010010';
const waPayload = value => Buffer.from(JSON.stringify({object:'whatsapp_business_account',
  entry:[{changes:[{field:'messages',value:{metadata:{phone_number_id:waConfig.phoneId},...value}}]}]}));
const waInbound = waPayload({contacts:[{wa_id:waPhone,profile:{name:'Contato Cloud'}}],
  messages:[{id:'wamid.ficticio.in',from:waPhone,type:'text',text:{body:waText}}]});
const sign = data => ({...company(first.host),signature:'sha256='+createHmac('sha256',waConfig.appSecret).update(data).digest('hex')});
await call(company(first.host),hook,401,'POST',waInbound);
await call(sign(waInbound),hook,200,'POST',waInbound);
await call(sign(waInbound),hook,200,'POST',waInbound);
const wxLeads = (await call(first,crm+'?q=Contato%20Cloud',200)).filter(lead=>lead.name==='Contato Cloud');
assert.equal(wxLeads.length,1);
const waLead = crm+'/'+wxLeads[0].id+'/whatsapp';
assert.deepEqual((await call(first,waLead,200)).messages.map(item=>item.body),[waText]);
assert.deepEqual((await call(second,waLead,200)).messages,[]);
if (process.env.IMOVEIS_WHATSAPP_MOCK_PORT) {
  const captured = [];
  const graph = createServer(async (req,res) => {
    let json='';
    for await (const chunk of req) json+=chunk;
    captured.push({url:req.url,token:req.headers.authorization,data:JSON.parse(json)});
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({messages:[{id:'wamid.ficticio.out'}]}));
  });
  await new Promise(resolve=>graph.listen(Number(process.env.IMOVEIS_WHATSAPP_MOCK_PORT),'127.0.0.1',resolve));
  try {
    const requestId = randomUUID();
    assert.equal((await call(first,waLead,200,'POST',{requestId})).state,'accepted');
    await call(first,waLead,409,'POST',{requestId});
    assert.equal(captured.length,1);
    assert.equal(captured[0].url,'/v25.0/1000000001/messages');
    assert.equal(captured[0].token,'Bearer '+waConfig.accessToken);
    assert.equal(captured[0].data.to,waPhone);
    assert.equal(captured[0].data.template.name,waConfig.templateName);
    const delivery = waPayload({statuses:[{id:'wamid.ficticio.out',status:'delivered',timestamp:'1796749500'}]});
    await call(sign(delivery),hook,200,'POST',delivery);
    assert((await call(first,waLead,200)).messages.some(item=>item.direction==='out' && item.state==='delivered'));
  } finally { graph.close(); }
}
console.log('WhatsApp Cloud: webhook autenticado, deduplicação e histórico por imobiliária.');

const queue = admin+'/importacoes/pdf/lotes';
const boundary = 'pdf-tenant-check';
const queueUpload = Buffer.from('--'+boundary+'\r\nContent-Disposition: form-data; name="file"; filename="isolamento.pdf"'+
  '\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4\n\r\n--'+boundary+'--\r\n');
const {id:queueId} = await call(first,queue,202,'POST',queueUpload,'multipart/form-data; boundary='+boundary);
await call(second,queue+'/'+queueId,404);
await call(second,queue+'/'+queueId+'/arquivo',404);
assert(!(await call(second,queue,200)).some(job => job.id===queueId));
assert((await call(first,queue,200)).some(job => job.id===queueId));


const input = {code:'REPETIDO',source:'Integração multiempresa',title:'Casa comercial',kind:'Casa',
  district:'Centro',city:'Cotia',price:350000,bedrooms:2,size:90,status:'Publicado',version:0};
const dashboard = admin+'/painel/resumo';
const firstOverview = await call(first,dashboard,200);
const secondOverview = await call(second,dashboard,200);
const {id: firstId} = await call(first,property,201,'POST',input);
const {id: secondId} = await call(second,property,201,'POST',input);
assert.equal((await call(first,dashboard,200)).total,firstOverview.total+1);
assert.equal((await call(second,dashboard,200)).total,secondOverview.total+1);
const own = await call(first,property+'/'+firstId,200);
await call(second,property+'/'+firstId,404);
await call(second,'/api/imoveis/'+firstId,404);
await call(second,property+'/'+firstId,409,'PUT',own.data);
const exports = await call(second,admin+'/exportacoes/imoveis',200);
assert(exports.properties.some(item => item.id === secondId));
assert(!exports.properties.some(item => item.id === firstId));
assert(!(await call(second,'/api/imoveis',200)).some(item => item.id === firstId));

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGMUi6hgYGBgYmBgYGBgAAAKkADqFPYWGgAAAABJRU5ErkJggg==', 'base64');
const upload = Buffer.concat([
  Buffer.from('--photo-boundary\r\nContent-Disposition: form-data; name="photo"; filename="photo.png"\r\nContent-Type: image/png\r\n\r\n'),
  png, Buffer.from('\r\n--photo-boundary--\r\n')
]);
const multipart = 'multipart/form-data; boundary=photo-boundary';
await call(first,property+'/'+firstId+'/fotos',201,'POST',upload,multipart);
await call(second,property+'/'+firstId+'/fotos',404,'POST',upload,multipart);
const {photos:[photo]} = await call(first, property+'/'+firstId,200);
await call(first,'/media/'+firstId+'/'+photo,200);
await call(second,'/media/'+firstId+'/'+photo,404);
await call(second,property+'/'+firstId+'/fotos/'+photo,404,'DELETE');
await call(second,property+'/'+firstId+'/fotos/'+photo+'/capa',404,'PUT');

await call(first,property+'/'+firstId+'/fotos',201,'POST',upload,multipart);
const {photos: order} = await call(first,property+'/'+firstId,200);
await call(second,property+'/'+firstId+'/fotos/ordem',404,'PUT',order);
await call(first,property+'/'+firstId+'/fotos/ordem',409,'PUT',[order[0],secondId]);
await call(first,property+'/'+firstId+'/fotos/ordem',204,'PUT',[...order].reverse());
assert.deepEqual((await call(first,property+'/'+firstId,200)).photos,[...order].reverse());

const keyPath = admin+'/integracoes/catalogo/chave';
const catalogApi = '/api/v1/catalogo/imoveis';
const {token: firstToken} = await call(first,keyPath,200,'POST');
const {token: secondToken} = await call(second,keyPath,200,'POST');
const firstReader = {...company(first.host),token:firstToken};
const secondReader = {...company(second.host),token:secondToken};
await call(first,catalogApi,401);
await call({...secondReader,token:firstToken},catalogApi,401);
const catalogPage = await call(firstReader,catalogApi+'?q=Casa&kind=Casa&page=1',200);
assert.equal(catalogPage.page,1);
assert.equal(catalogPage.pageSize,30);
assert(catalogPage.properties.some(item => item.id === firstId));
assert(!catalogPage.properties.some(item => item.id === secondId));
const item = await call(firstReader,catalogApi+'/'+firstId,200);
assert(!Object.hasOwn(item,'notes'));
assert.deepEqual(await call(firstReader,item.photos[0],200),png);
await call(secondReader,item.photos[0],404);
await call(secondReader,catalogApi+'/'+firstId,404);
const {id: catalogDraftId} = await call(first,property,201,'POST',{...input,code:'RASCUNHO-API',status:'Rascunho'});
await call(firstReader,catalogApi+'/'+catalogDraftId,404);
const spec = await call(first,'/docs/catalogo/catalogo-v1.json',200);
assert(spec.paths[catalogApi]);
assert.equal(spec.components.securitySchemes.CatalogBearer.scheme,'bearer');
assert(!spec.paths[keyPath]);
await call(first,keyPath,204,'DELETE');
await call(firstReader,catalogApi,401);
const {token: renewed} = await call(first,keyPath,200,'POST');
let limited;
for (let batch = 0; batch < 13 && !limited; batch++) {
  const responses = await Promise.all(Array.from({length:20}, () =>
    call({...firstReader,token:renewed},catalogApi+'?q=sem-resultado', [200,429])));
  limited = responses.find(response => response.status === 429);
}
assert(Number(limited?.headers['retry-after']) > 0);
await call(secondReader,catalogApi,200);
await call(first,keyPath,204,'DELETE');
console.log('API autenticada: Swagger, chave por imobiliária, revogação, filtros e proteção de rascunhos e fotos.');

const firstAdmin = (await call(first,staff,200)).find(user => user.username === 'admin');
assert(!(await call(second,staff,200)).some(user => user.id === firstAdmin.id));
assert((await call(first,crm+'/responsaveis',200)).some(user => user.id === firstAdmin.id));
assert(!(await call(second,crm+'/responsaveis',200)).some(user => user.id === firstAdmin.id));
await call(second,staff+'/'+firstAdmin.id,404,'PUT',{active:false});
const lead = {name:'Contato de homologação',status:'new',propertyId:firstId,assignedTo:firstAdmin.id};
const {id:leadId} = await call(first,crm,201,'POST',lead);
await call(first,crm+'/'+leadId,204,'PUT',{...lead,status:'visit'});
await call(first,crm+'/'+leadId,204,'PUT',{...lead,status:'visit'});
assert.deepEqual((await call(first,crm+'/'+leadId+'/historico',200)).map(event => event.status),['visit','new']);
await call(second,crm+'/'+leadId+'/historico',404);
await call(second,crm,400,'POST',lead);
await call(second,crm+'/'+leadId,404,'PUT',{...lead,propertyId:secondId,assignedTo:null});
assert(!(await call(second,crm,200)).some(item => item.id === leadId));

await call(first,admin+'/vitrine/identidade',204,'PUT',{name:'Imobiliária A',whatsapp:'5511999990001'});
await call(second,admin+'/vitrine/identidade',204,'PUT',{name:'Imobiliária B',whatsapp:'5511999990002'});
await call(first,admin+'/vitrine/tema',204,'PUT',{template:'premium',accentColor:'#123456'});
await call(first,admin+'/vitrine/logo',204,'PUT',upload,multipart);
await call(first,'/media/vitrine/logo',200);
await call(second,'/media/vitrine/logo',404);
assert.equal((await call(first,storefront,200)).name,'Imobiliária A');
const config = await call(second,storefront,200);
assert.equal(config.name,'Imobiliária B');
assert.equal(config.whatsapp,'5511999990002');
assert.deepEqual(config.menu,[]);
assert.equal((await call(second,'/api/vitrine/tema',200)).template,'modern');

const theme = admin+'/vitrine/tema';
await call(first,theme+'/rascunho',204,'PUT',{template:'boutique',accentColor:'#42A083'});
const themeEditor = await call(first,theme+'/editor',200);
assert.equal(themeEditor.draft.template,'boutique');
assert.equal(themeEditor.published.template,'premium');
assert.equal((await call(second,theme+'/editor',200)).draft,null);
assert.equal((await call(first,'/api/vitrine/tema',200)).template,'premium');
await call(first,theme,204,'PUT',{template:'minimal',accentColor:'#234567'});
assert.equal((await call(first,'/api/vitrine/tema',200)).template,'minimal');
await call(first,theme+'/restaurar',204,'POST');
assert.equal((await call(first,'/api/vitrine/tema',200)).template,'premium');

const heroAdmin = admin+'/vitrine/hero/';
const heroPublic = '/media/vitrine/hero';
const heroUpload = Buffer.concat([Buffer.from('--hero-boundary\r\nContent-Disposition: form-data; name="mode"\r\n\r\nupload\r\n'+
  '--hero-boundary\r\nContent-Disposition: form-data; name="image"; filename="hero.png"\r\nContent-Type: image/png\r\n\r\n'),
  png, Buffer.from('\r\n--hero-boundary--\r\n')]);
const heroMultipart = 'multipart/form-data; boundary=hero-boundary';
const propertyHero = (id,photo) => Buffer.from(['mode=property','propertyId='+id,'photoId='+photo].join('&'));
const formContent = 'application/x-www-form-urlencoded';
await call(first,heroAdmin+'premium',204,'PUT',heroUpload,heroMultipart);
assert.equal((await call(first,heroAdmin+'premium',200)).draft,true);
assert.deepEqual(await call(first,heroAdmin+'premium/imagem',200),png);
await call(company(first.host),heroAdmin+'premium/imagem',401);
await call(first,heroPublic,404);
await call(second,heroAdmin+'premium',400,'PUT',propertyHero(firstId,photo),formContent);
await call(first,theme,204,'PUT',{template:'premium',accentColor:'#123456'});
assert.equal((await call(first,heroAdmin+'premium',200)).draft,false);
assert.deepEqual(await call(first,heroPublic,200),png);
assert.equal((await call(first,storefront,200)).banner,heroPublic);
await call(second,heroPublic,404);
await call(first,heroAdmin+'boutique',204,'PUT',propertyHero(firstId,photo),formContent);
await call(first,theme,204,'PUT',{template:'boutique',accentColor:'#123456'});
assert.deepEqual(await call(first,heroPublic,200),png);
await call(first,heroAdmin+'boutique',204,'PUT',Buffer.from('mode=default'),formContent);
assert.deepEqual(await call(first,heroPublic,200),png);
await call(first,theme,204,'PUT',{template:'boutique',accentColor:'#123456'});
await call(first,heroPublic,404);
await call(first,theme,204,'PUT',{template:'premium',accentColor:'#123456'});
console.log('Hero por modelo: upload, foto publicada, rascunho, fallback e isolamento.');
const signature = '/modelos/'+'b'.repeat(64);
assert.deepEqual(await call(first,importPath+signature,200),[]);
assert.equal((await call(second,importPath+signature,200))[0].source,'Outro tenant');
await call(first,importPath+'/historico/94001/arquivo',404);
await call(second,importPath+'/historico/94001/arquivo',200);
const firstFailures = await call(first,importPath+'/falhas',200);
await call(second,importPath+'/confirmacao',409,'POST',{
  source:input.source,filename:'outro.csv',rows:[own]
});
assert.deepEqual(await call(first,importPath+'/falhas',200),firstFailures);
const [failure] = await call(second,importPath+'/falhas',200);
assert.equal(failure.operation,'Confirmação do lote');
assert.equal(failure.status,409);
const [matched] = await call(second,importPath+'/conferencia',200,'POST',{source:input.source,codes:[input.code]});
assert.equal(matched.id,secondId);
console.log('Isolamento de duas imobiliárias verificado por domínio, sessão, imóveis, fotos, exportação, usuários, CRM, vitrine e importação.');

const {id:visitLead} = await call(first,crm,201,'POST',{name:'Contato com visita',status:'new',propertyId:firstId});
await call(second,crm+'/'+visitLead+'/assumir',409,'POST');
await call(first,crm+'/'+visitLead+'/assumir',204,'POST');
await call(first,crm+'/'+visitLead+'/assumir',409,'POST');
await call(first,crm+'/'+visitLead+'/primeiro-contato',204,'POST');
const visit = crm+'/'+visitLead+'/visita';
const future = new Date(Date.now()+86400000).toISOString();
await call(first,visit,204,'PUT',{state:'scheduled',at:future});
await call(second,visit,409,'PUT',{state:'confirmed'});
await call(first,visit,204,'PUT',{state:'confirmed'});
const [scheduled] = (await call(first,crm+'?status=visit',200)).filter(item => item.id===visitLead);
assert.equal(scheduled.visitState,'confirmed');
assert(scheduled.firstContactAt);
await call(first,visit,204,'PUT',{state:'cancelled'});
assert((await call(first,crm+'?status=contacted',200)).some(item => item.id===visitLead && item.visitState==='cancelled'));

const olx = admin+'/integracoes/olx';
const feedPath = '/integracoes/olx/feed.xml';
await call(first,feedPath,404);
await call(first,olx,204,'PUT',{origin:'https://imoveis-ci.test',email:'contato@example.test',
  contactName:'Imobiliária de teste',phone:'11999991234',enabled:true});
const listing = {zip:'06700-000',state:'SP',description:'Descrição pública de homologação do imóvel com mais de cinquenta caracteres.'};
await call(second,olx+'/imoveis/'+firstId,400,'PUT',listing);
await call(first,olx+'/imoveis/'+firstId,204,'PUT',listing);
const feedXml = String(await call(first,feedPath,200));
assert(feedXml.includes('<PostalCode>06700000</PostalCode>'));
assert(feedXml.includes(firstId) && !feedXml.includes(secondId));
await call(second,feedPath,404);
const callbackPath = '/integracoes/olx/retorno';
const {key:callbackToken} = await call(first,olx+'/retorno/chave',200,'POST');
const receipt = {propertyId:firstId, processedAt:new Date(Date.now()+100).toISOString(),
  status:'published',detail:'Anúncio aprovado no adaptador de teste'};
await call(company(first.host),callbackPath,401,'POST',receipt);
await call({...company(second.host),token:callbackToken},callbackPath,401,'POST',receipt);
const portal = {...company(first.host),token:callbackToken};
await call(portal,callbackPath,204,'POST',{...receipt,propertyId:secondId});
await call(portal,callbackPath,204,'POST',receipt);
await call(portal,callbackPath,204,'POST',{...receipt,status:'rejected'});
await call(portal,callbackPath,204,'POST',{...receipt,processedAt:new Date(Date.now()-1000).toISOString(),status:'removed'});
const confirmed = await call(first,olx+'/imoveis/'+firstId,200);
assert.equal(confirmed.resultStatus,'published');
assert.equal(confirmed.resultDetail,receipt.detail);
assert.equal((await call(second,olx+'/imoveis/'+secondId,200)).resultStatus,null);
await call(first,olx+'/retorno/chave',204,'DELETE');
await call(portal,callbackPath,401,'POST',receipt);
await call(first,olx+'/imoveis/'+firstId,204,'DELETE');
assert(!String(await call(first,feedPath,200)).includes(firstId));
console.log('CRM e OLX: atendimento, visita, isolamento e publicação do feed verificados.');

const operator = {...first, platformKey};
const platform = '/api/platform/imobiliarias';
const tenantInput = {
  slug:'provisionamento-ci', name:'Imobiliária provisionada', username:'admin',
  password:'nova_senha_exclusiva_de_teste_2026'
};
await call(first,platform,404,'POST',tenantInput);
await call({...second,platformKey},platform,403,'POST',tenantInput);
const {id:tenantId} = await call(operator,platform,201,'POST',tenantInput);
await call(operator,platform,409,'POST',tenantInput);
const tenantPath = platform+'/'+tenantId;
const created = company('provisionamento-ci.test');
const {dnsRecord,dnsValue} = await call(operator,tenantPath+'/dominios',200,'POST',{hostname:created.host});
assert.equal(dnsRecord,'_imoveis-saas.'+created.host);
assert.match(dnsValue,/^imoveis-verify=[0-9a-f]{64}$/);
await call(created,'/health',421);
const verification = tenantPath+'/dominios/'+created.host+'/verificacao';
await call(operator,verification,409,'POST',{dnsValue:'imoveis-verify='+('0'.repeat(64))});
await call(created,'/health',421);
await call(operator,verification,204,'POST',{dnsValue});
await call(operator,verification,409,'POST',{dnsValue});
await call(created,admin+'/login',204,'POST',{username:tenantInput.username,password:tenantInput.password});
assert.deepEqual(await call(created,'/api/imoveis',200),[]);
await call(operator,tenantPath+'/estado',204,'PUT',{status:'suspended'});
await call(created,admin+'/session',421);
await call(operator,tenantPath+'/estado',204,'PUT',{status:'active'});
await call(created,'/health',200);
console.log('Cadastro, verificação de domínio, acesso do administrador inicial e suspensão verificados.');

const catalog = '/api/catalogo/';
const publicFirst = catalog + 'legacy';
const publicSecond = catalog + 'homologacao';
const visitor = {...company(first.host), origin:'https://www.imoveissp.test'};
const {id:draftId} = await call(first,property,201,'POST',{...input,code:'RASCUNHO-EXTERNO',status:'Rascunho',notes:'Anotação interna'});
await call(first,property+'/'+draftId+'/fotos',201,'POST',upload,multipart);
const {photos:[draftPhoto]} = await call(first,property+'/'+draftId,200);
const listings = await call(visitor,publicFirst+'/imoveis',200);
assert(listings.some(item => item.id === firstId));
assert(!listings.some(item => item.id === secondId || item.id === draftId));
const {data:publicData} = await call(visitor,publicFirst+'/imoveis/'+firstId,200);
assert(!('source' in publicData || 'notes' in publicData || 'version' in publicData));
await call(visitor,publicSecond+'/imoveis/'+firstId,404);
await call(visitor,publicFirst+'/imoveis/'+draftId,404);
await call({...visitor,cookie:first.cookie},publicFirst+'/media/'+draftId+'/'+draftPhoto,404);
await call(visitor,publicFirst+'/media/'+firstId+'/'+photo,200);
await call(visitor,publicSecond+'/media/'+firstId+'/'+photo,404);
const interest = {submissionId:randomUUID(),name:'Interesse pela vitrine',phone:'(11) 99999-1234',message:'Gostaria de visitar.'};
const interestPath = '/imoveis/'+firstId+'/interesse';
await call(visitor,publicFirst+interestPath,400,'POST',{...interest,phone:null});
await call(visitor,publicSecond+interestPath,404,'POST',interest);
await call(visitor,publicFirst+'/imoveis/'+draftId+'/interesse',404,'POST',interest);
await call(visitor,publicFirst+interestPath,204,'POST',interest);
await call(company(first.host),'/api'+interestPath,204,'POST',interest);
const [interested] = (await call(first,crm,200)).filter(lead => lead.id === interest.submissionId);
assert.equal(interested.propertyId,firstId);
assert.equal(interested.notes,interest.message);
assert.equal(interested.status,'new');
assert.equal((await call(first,crm,200)).filter(lead => lead.name === interest.name).length,1);
assert(!(await call(second,crm,200)).some(lead => lead.id === interest.submissionId));
assert.equal((await call(first,crm+'/'+interested.id+'/historico',200))[0].changedBy,'Vitrine');
console.log('Captação da vitrine validada: contato, imóvel publicado, repetição e isolamento.');
const externalBrand = await call(visitor,publicFirst+'/vitrine/configuracao',200);
assert.equal(externalBrand.name,'Imobiliária A');
assert.equal(externalBrand.logo,publicFirst+'/media/vitrine/logo');
await call(visitor,externalBrand.logo,200);
assert.equal((await call(visitor,publicFirst+'/vitrine/tema',200)).template,'premium');
assert.equal((await call(visitor,publicSecond+'/vitrine/configuracao',200)).name,'Imobiliária B');
await call(operator,tenantPath+'/estado',204,'PUT',{status:'suspended'});
await call(visitor,catalog+tenantInput.slug+'/imoveis',404);
await call(visitor,catalog+'inexistente/imoveis',404);
await call(visitor,admin+'/vitrine/pacote',401);
const externalZip = await call(first,admin+'/vitrine/pacote',200);
assert.equal(externalZip.subarray(0,4).toString('hex'),'504b0304');
if (process.env.IMOVEIS_EXTERNAL_ZIP) await writeFile(process.env.IMOVEIS_EXTERNAL_ZIP,externalZip);
console.log('Catálogo externo e pacote da vitrine verificados com isolamento, mídia pública e CORS.');
