import {request} from './api.js';
import {escape} from './ui.js';
import {bindIntegrationKey, integrationKeyControls} from './integration-key.js';

const path = '/api/admin/integracoes/sincronizacao';

export async function mountCatalogSync(panel, isCurrent) {
  if (!panel.isConnected || !isCurrent()) return;
  panel.innerHTML = '<h3>Sincronização de imóveis</h3>'+
    '<form data-new-connector class="grid">'+
    '<label>Origem do catálogo<input name="name" required maxlength="100"></label>'+
    '<label>Tipo de conector<select name="kind"><option value="json">Lotes JSON</option>'+
    '<option value="demo">Fonte simulada</option></select></label>'+
    '<label>Intervalo em minutos<input name="minutes" type="number" min="1" max="1440" value="15" required></label>'+
    '<div class="row"><button>Cadastrar conector</button><button type="button" class="alt" data-sync-refresh>Atualizar resultados</button></div></form>'+
    '<p data-sync-status role="status"></p><div data-connectors></div>';
  const form = panel.querySelector('[data-new-connector]');
  const holder = panel.querySelector('[data-connectors]');
  const status = panel.querySelector('[data-sync-status]');
  let pending = false;
  async function refresh() {
    const items = await request(path);
    if (!panel.isConnected || !isCurrent()) return;
    holder.innerHTML = items.map(item => {
      const running = item.enabled && item.revision > item.appliedRevision;
      const result = item.result;
      const summary = running && item.attempts >= 3 ? 'Falhou após três tentativas' :
        running ? 'Revisão '+item.revision+' aguardando execução' : item.enabled ? 'Aguardando novo lote' : 'Pausado';
      return '<details class="box" data-connector="'+escape(item.id)+'"><summary>'+escape(item.name)+' · '+escape(summary)+'</summary>'+
        '<form class="grid" data-configure><label>Intervalo em minutos<input name="minutes" type="number" min="1" max="1440" required value="'+
        item.minutes+'"></label><label><input name="enabled" type="checkbox"'+(item.enabled?' checked':'')+
        '> Conector ativo</label><div class="row"><button>Salvar conector</button>'+
        (item.kind === 'demo' ? '<button type="button" class="alt" data-simulate'+(item.enabled?'':' disabled')+'>Gerar lote simulado</button>' : '')+
        (running ? '<button type="button" class="alt" data-run>Executar lote agora</button>' : '')+'</div></form>'+
        (item.kind === 'json' ? '<p>Recepção de lotes <code>/integracoes/sincronizacao/'+escape(item.id)+'/lotes</code></p>'+
          integrationKeyControls(item.keyed,'do conector') : '')+
        (result ? '<p>Revisão '+item.appliedRevision+' · '+result.created+' criado(s) · '+result.updated+' atualizado(s) · '+
          result.unchanged+' sem mudanças · '+result.absent+' ausente(s) no lote.</p>'+
          (result.conflicts.length ? '<p>Conflitos preservados · '+escape(result.conflicts.join(', '))+'</p>' : '') : '')+'</details>';
    }).join('');
    for (const item of items) {
      const section = holder.querySelector('[data-connector="'+item.id+'"]');
      const endpoint = path+'/'+item.id;
      const settings = section.querySelector('form');
      settings.onsubmit = event => {
        event.preventDefault();
        perform(() => request(endpoint,'PUT',{minutes:Number(settings.elements.minutes.value),
          enabled:settings.elements.enabled.checked}),'Conector salvo.',item.id);
      };
      const simulate = section.querySelector('[data-simulate]');
      if (simulate) simulate.onclick = () => perform(() => request(endpoint+'/simular','POST'),
        'Lote simulado recebido.',item.id);
      const run = section.querySelector('[data-run]');
      if (run) run.onclick = () => perform(() => request(endpoint+'/executar','POST'),
        'Execução solicitada. Use Atualizar resultados para acompanhar.',item.id);
      if (item.kind === 'json') bindIntegrationKey(section,endpoint+'/chave',item.keyed,'do conector','key');
    }
  }
  async function perform(action, message, open) {
    if (pending) return;
    pending = true;
    try {
      const result = await action();
      await refresh();
      if (open || result?.id) {
        const detail = holder.querySelector('[data-connector="'+(open || result.id)+'"]');
        if (detail) detail.open = true;
      }
      status.textContent = message;
    } catch (error) { status.textContent = error.message; }
    finally { pending = false; }
  }
  form.onsubmit = event => {
    event.preventDefault();
    perform(() => request(path,'POST',{name:form.elements.name.value,kind:form.elements.kind.value,
      minutes:Number(form.elements.minutes.value),enabled:true}),'Conector cadastrado.');
  };
  panel.querySelector('[data-sync-refresh]').onclick = () => perform(async () => {},'Resultados atualizados.');
  try { await refresh(); } catch (error) { status.textContent = error.message; }
}
