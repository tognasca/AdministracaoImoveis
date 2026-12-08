import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const base = process.env.IMOVEIS_URL ?? 'http://127.0.0.1:5086';
const password = process.env.IMOVEIS_ADMIN_PASSWORD;
assert(password, 'Configure IMOVEIS_ADMIN_PASSWORD para a instalação de demonstração.');
const marker = process.argv[2];
assert.equal(marker, '--base-de-demonstracao', 'Confirme o destino com --base-de-demonstracao.');
let cookie;
async function call(path, method = 'GET', data) {
  const headers = {'X-Imoveis-Action':'1'};
  if (cookie) headers.Cookie = cookie;
  if (data && !(data instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    data = JSON.stringify(data);
  }
  const response = await fetch(new URL('/api/admin/'+path,base),{method,headers,body:data});
  if (!response.ok) throw Error(`${path} retornou HTTP ${response.status}: ${await response.text()}`);
  if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
  return response.headers.get('content-type')?.includes('application/json') ? response.json() : null;
}

await call('login','POST',{username:'admin',password});
const source = 'Demonstração Reserva Urbana';
const listings = [
  {code:'DEMO-101', title:'Apartamento com varanda no Alto de Pinheiros', city:'São Paulo',
    district:'Alto de Pinheiros', kind:'Apartamento', price:1450000, bedrooms:3, size:123, status:'Publicado'},
  {code:'DEMO-102', title:'Casa com jardim na Granja Viana', city:'Cotia', district:'Granja Viana',
    kind:'Casa', price:1280000, bedrooms:4, size:236, status:'Publicado'},
  {code:'DEMO-103', title:'Studio mobiliado perto do metrô Fradique', city:'São Paulo', district:'Pinheiros',
    kind:'Studio', price:0, bedrooms:1, size:34, status:'Publicado',
    rental:{monthlyRent:3400,condoFee:580,monthlyIptu:120}},
  {code:'DEMO-104', title:'Apartamento em reforma na Vila Madalena', city:'São Paulo', district:'Vila Madalena',
    kind:'Apartamento', price:990000, bedrooms:2, size:76, status:'Rascunho'}
];
const photos = process.argv.slice(3);
assert(photos.length <= listings.length, 'Envie no máximo uma foto JPEG por imóvel.');
const assets = await Promise.all(photos.map(path => readFile(path)));
for (const [index, listing] of listings.entries()) {
  const matches = await call('imoveis?q='+encodeURIComponent(listing.code));
  const existing = matches.find(item => item.data.source === source && item.data.code === listing.code);
  const id = existing?.id ?? (await call('imoveis','POST',{...listing,source,version:0})).id;
  if (assets[index] && !existing?.photos.length) {
    const form = new FormData();
    form.append('photo',new Blob([assets[index]],{type:'image/jpeg'}),listing.code+'.jpg');
    await call('imoveis/'+id+'/fotos','POST',form);
  }
  if (index < 2) {
    const name = ['Marina Nogueira','Rafael Almeida'][index];
    const leads = await call('crm/leads?q='+encodeURIComponent(name));
    if (!leads.some(lead => lead.name === name && lead.propertyId === id))
      await call('crm/leads','POST',{name,propertyId:id,status:'new',
        notes:'Contato fictício para a apresentação.'});
  }
}
console.log('Catálogo de demonstração disponível com venda, locação, rascunho e contatos fictícios.');
