import {readFile} from 'node:fs/promises';

const [mode, filename] = process.argv.slice(2);
const origin = new URL(process.env.IMOVEIS_INTEGRATION_ORIGIN ?? 'http://127.0.0.1:5086');
const key = process.env.IMOVEIS_INTEGRATION_KEY;
const connector = process.env.IMOVEIS_CONNECTOR_ID;
if (!filename || !['catalogo','retorno-olx'].includes(mode) || !key || !/^[a-f0-9]{64}$/i.test(key))
  throw Error('Use catalogo ou retorno-olx, o arquivo JSON e uma chave em IMOVEIS_INTEGRATION_KEY.');
if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash ||
    !(origin.protocol === 'https:' || (origin.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(origin.hostname))))
  throw Error('Informe a origem HTTPS da imobiliária, ou HTTP em localhost.');
if (mode === 'catalogo' && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(connector ?? ''))
  throw Error('Informe o identificador em IMOVEIS_CONNECTOR_ID.');
const input = await readFile(filename);
if (input.length > 512_000) throw Error('O arquivo ultrapassa 512 KB.');
const json = JSON.parse(input.toString('utf8'));
const entries = mode === 'retorno-olx' && Array.isArray(json) ? json : [json];
if (entries.length < 1 || entries.length > 100) throw Error('Informe de 1 a 100 retornos por arquivo.');
const route = mode === 'catalogo' ? '/integracoes/sincronizacao/'+connector+'/lotes' : '/integracoes/olx/retorno';
for (const [index, entry] of entries.entries()) {
  const response = await fetch(new URL(route,origin),{method:'POST',redirect:'error',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify(entry),
    signal:AbortSignal.timeout(15_000)});
  if (!response.ok) throw Error('Evento '+(index+1)+' recusado (HTTP '+response.status+').');
}
console.log(entries.length+' envio(s) recebido(s). Acompanhe o resultado em Configurações.');
