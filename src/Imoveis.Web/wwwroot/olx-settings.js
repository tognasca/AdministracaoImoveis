import {escape, report} from './ui.js';
import {request} from './api.js';
import {integrationKeyControls, bindIntegrationKey} from './integration-key.js';

export async function mountOlx(holder,isCurrent) {
  const path = '/api/admin/integracoes/olx';
  try {
    const {settings,url} = await request(path);
    if (!holder.isConnected || !isCurrent()) return;
    holder.innerHTML = '<h3>Publicar imóveis na OLX (VRSync)</h3><p>Gere o XML dos imóveis publicados na sua vitrine e cadastre o endereço do feed no Canal Pro. Para trazer imóveis de outra fonte, envie o arquivo XML ou VRSync na seção Importar arquivos.</p><form id="olx-feed" class="grid">'+
      '<label>Endereço base da sua vitrine<input name="origin" type="url" required placeholder="https://imoveis.suaempresa.com.br" aria-describedby="olx-origin-help" value="'+escape(settings?.origin ?? '')+'"><small id="olx-origin-help">Use o domínio da sua vitrine. Links de anúncios da OLX são páginas e não contêm o XML do feed.</small></label>'+
      '<label>Nome do contato<input name="contactName" maxlength="100" required value="'+escape(settings?.contactName ?? '')+'"></label>'+
      '<label>E-mail do contato<input name="email" type="email" required value="'+escape(settings?.email ?? '')+'"></label>'+
      '<label>Telefone do contato<input name="phone" type="tel" maxlength="25" required value="'+escape(settings?.phone ?? '')+'"></label>'+
      '<label><span><input name="enabled" type="checkbox"'+(settings?.enabled?' checked':'')+'> Disponibilizar feed público</span></label>'+
      '<div class="row"><button type="submit">Salvar configuração</button></div></form>'+
      (settings?.enabled && url ? '<p>URL para cadastrar no Canal Pro</p><input aria-label="URL do feed" readonly value="'+escape(url)+'">'+
        '<div class="row"><a class="btn alt" target="_blank" rel="noopener noreferrer" href="'+escape(url)+'">Abrir XML VRSync</a></div>' : '')+
      (settings ? '<details id="olx-callback"><summary>Retorno de publicação</summary>'+
        '<p>Configure um adaptador do portal para enviar resultados para <code>/integracoes/olx/retorno</code>.</p>'+
        integrationKeyControls(settings.callbackConfigured,'de retorno')+'</details>' : '')+
      '<form id="olx-search" class="row"><label>Buscar imóvel publicado<input name="query" type="search" maxlength="120"></label>'+
      '<button class="alt">Buscar no catálogo</button></form><form id="olx-listing" class="grid">'+
      '<label>Imóvel<select name="property" required><option value="">Busque um imóvel</option></select></label>'+
      '<label>CEP<input name="zip" required maxlength="9" inputmode="numeric"></label>'+
      '<label>UF<input name="state" required maxlength="2"></label>'+
      '<label>Descrição pública<textarea name="description" required minlength="50" maxlength="3000"></textarea></label>'+
      '<div class="row"><button type="submit">Incluir ou atualizar anúncio</button>'+
      '<button type="button" class="alt" id="olx-remove">Retirar do feed</button></div></form><p role="status" id="olx-feedback"></p>';
    holder.hidden = false;
    const feedback = holder.querySelector('#olx-feedback');
    const feed = holder.querySelector('#olx-feed');
    const search = holder.querySelector('#olx-search');
    const listing = holder.querySelector('#olx-listing');
    const property = listing.elements.property;
    const listingPath = id => path+'/imoveis/'+encodeURIComponent(id);
    if (settings) bindIntegrationKey(holder.querySelector('#olx-callback'),path+'/retorno/chave',
      settings.callbackConfigured,'de retorno','key');

    async function perform(action) {
      try { await action(); } catch (error) { feedback.textContent = error.message; }
    }
    feed.onsubmit = event => {
      event.preventDefault();
      perform(async () => {
        const values = Object.fromEntries(new FormData(feed));
        const origin = new URL(values.origin.trim());
        if (origin.hostname === 'olx.com.br' || origin.hostname.endsWith('.olx.com.br'))
          throw Error('Este é um endereço da OLX. Informe o domínio HTTPS da sua vitrine para gerar o XML. Para importar, selecione um arquivo XML ou VRSync.');
        if (origin.protocol !== 'https:' || origin.pathname !== '/' || origin.search || origin.hash || origin.username || origin.password)
          throw Error('Informe somente o endereço base HTTPS da sua vitrine, sem caminho ou parâmetros.');
        await request(path,'PUT',{...values,enabled:feed.elements.enabled.checked});
        await mountOlx(holder,isCurrent);
        holder.querySelector('#olx-feedback').textContent = 'Configuração salva.';
      });
    };
    search.onsubmit = event => {
      event.preventDefault();
      perform(async () => {
        const query = search.elements.query.value.trim();
        if (/^https?:\/\//i.test(query))
          throw Error('A busca consulta imóveis já publicados no seu catálogo. Use título, código ou localização.');
        const homes = await request('/api/imoveis?q='+encodeURIComponent(query));
        property.replaceChildren(new Option('Selecione um imóvel',''),
          ...homes.map(home => new Option(home.data.code+' · '+home.data.title,home.id)));
        property.onchange();
        if (!homes.length) feedback.textContent = 'Nenhum imóvel publicado encontrado.';
      });
    };
    property.onchange = () => perform(async () => {
      const id = property.value;
      const info = id ? await request(listingPath(id)) : {};
      if (id !== property.value) return;
      for (const field of ['zip','state','description']) listing.elements[field].value = info[field] ?? '';
      const labels = {published:'Publicado pelo portal',rejected:'Recusado pelo portal',removed:'Retirado pelo portal'};
      feedback.textContent = info.resultStatus ? [labels[info.resultStatus],
        new Date(info.resultAt).toLocaleString('pt-BR'),info.resultDetail].filter(Boolean).join(' · ') :
        info.zip ? 'Imóvel configurado para o feed. Aguardando retorno do portal.' : '';
    });
    listing.onsubmit = event => {
      event.preventDefault();
      perform(async () => {
        await request(listingPath(property.value),'PUT',Object.fromEntries(new FormData(listing)));
        feedback.textContent = 'Anúncio configurado para o feed.';
      });
    };
    holder.querySelector('#olx-remove').onclick = () => perform(async () => {
      if (!property.value) throw Error('Selecione um imóvel.');
      await request(listingPath(property.value),'DELETE');
      for (const field of ['zip','state','description']) listing.elements[field].value = '';
      feedback.textContent = 'Imóvel retirado do feed.';
    });
  } catch (error) {
    if (error.status !== 403 && holder.isConnected && isCurrent()) report(error.message);
  }
}
