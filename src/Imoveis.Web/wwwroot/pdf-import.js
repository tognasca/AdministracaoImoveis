import {app, escape, notice, report} from './ui.js';
import {adminNav, bindLogout} from './admin-ui.js';
import {request} from './api.js';
import {prepare, preparePriceUpdates, importReviewTable, bindReviewFilters} from './imports.js';
import {classifyPdfPages, pdfRowCells, readPdfBlock, ensurePdfCodes, applyPdfTitleSuggestions} from './pdf-rows.js';

import {excel} from './import-files.js';
import {pdfWorkbook, pdfCorrections} from './pdf-excel.js';
import {zoneSelect} from './property-zones.js';
import {suggestPdfPhotos} from './pdf-photo-suggestions.js';

const endpoint = '/api/admin/importacoes';
const jobs = endpoint+'/pdf/lotes';
const columns = [
  ['code','Código',80], ['title','Título',160], ['kind','Tipo',80], ['district','Bairro',100],
  ['city','Cidade',100], ['zone','Zona',40], ['location','Bairro e cidade',200], ['price','Preço',32],
  ['bedrooms','Dormitórios',24], ['size','Área (m²)',32], ['notes','Observações internas',2000]
];
const mapping = columns.map(([key]) => key);

export function mountPdfImport(isCurrent) {
  let file, rows = [], information = [], source = '', model = 'generic';
  let busy = false, pricesOnly = false, scrollObserver;
  let pendingPages = [], pageMethods = [];
  function shell(content) {
    scrollObserver?.disconnect();
    app.innerHTML = adminNav() + '<h2>Tratar PDF de imóveis</h2>' + notice + content;
    bindLogout();
  }
  function choose(message = '') {
    file = undefined; rows = []; information = []; source = ''; model = 'generic'; pricesOnly = false; pendingPages = []; pageMethods = [];
    shell('<form id="pdf-upload" class="box"><label>Arquivo PDF<input name="file" type="file" accept=".pdf,application/pdf" required></label>' +
      '<label>Modo de leitura (opcional)<select name="model"><option value="auto">Automático — recomendado para qualquer fornecedor</option>' +
      '<option value="kallas">Tabelão de empreendimentos Kallas e Kazzas</option><option value="generic">Tabelas por cabeçalho e texto corrido</option></select></label>' +
      '<p class="muted">PDF de até 8 MB e 100 páginas. A leitura por OCR é limitada a 20 páginas digitalizadas por arquivo. O modo automático analisa os blocos e cabeçalhos, sem exigir planilha padrão. Nas tabelas, os cabeçalhos orientam o preenchimento: Valor → Preço, Metragem → Área, Dorms → Dormitórios. Confira os valores na grade antes de importar.</p><button>Extrair texto</button></form>' +
      '<section class="box"><h3>Lotes de PDF</h3><p>O PDF e a leitura ficam disponíveis para conferência por 24 horas.</p><div id="pdf-jobs"></div></section>' +
      '<section class="box"><h3>Retomar uma revisão pelo Excel</h3><label>Excel corrigido (.xlsx)<input id="pdf-corrected" type="file" accept=".xlsx"></label><p class="muted">Use a planilha exportada nesta tela para continuar a conferência.</p></section>');
    if (message) report(message);
    app.querySelector('#pdf-corrected').onchange = event => loadCorrections(event.target.files[0]);
    const form = app.querySelector('#pdf-upload');
    const list = app.querySelector('#pdf-jobs');
    const button = form.querySelector('button');
    const labels = {queued:'Na fila',running:'Em leitura',ready:'Pronto para revisão',failed:'Falhou'};
    async function refreshJobs() {
      if (!list.isConnected || !isCurrent()) return;
      try {
        const items = await request(jobs);
        if (!list.isConnected || !isCurrent()) return;
        list.innerHTML = items.length ? '<ul>'+items.map(item => '<li>'+escape(item.filename)+' · '+labels[item.state]+
          ' <button type="button" class="alt" data-job="'+escape(item.id)+'">Abrir lote</button></li>').join('')+'</ul>' :
          '<p>Nenhum lote recente.</p>';
      } catch (error) {
        if (list.isConnected && isCurrent()) list.textContent = error.message;
      }
    }
    async function openJob(id, upload) {
      while (isCurrent() && form.isConnected) {
        const job = await request(jobs+'/'+id);
        if (!isCurrent() || !form.isConnected) return;
        if (job.state === 'failed') throw Error(job.error || 'A leitura falhou.');
        if (job.state === 'ready') {
          if (!upload) {
            const response = await fetch(jobs+'/'+id+'/arquivo');
            if (!response.ok) throw Error('Não foi possível recuperar o PDF do lote.');
            upload = new File([await response.blob()],job.filename,{type:'application/pdf'});
          }
          if (isCurrent() && form.isConnected) await applyReading(upload,job.model,job.result);
          return;
        }
        report(labels[job.state]+'. Você pode voltar pelo painel Lotes de PDF.');
        await new Promise(resolve => setTimeout(resolve,2000));
      }
    }
    async function run(action) {
      if (busy) return;
      button.disabled = busy = true;
      try { await action(); }
      catch (error) { if (isCurrent()) report(error.message); }
      finally { button.disabled = busy = false; await refreshJobs(); }
    }
    form.onsubmit = event => {
      event.preventDefault();
      const upload = form.elements.file.files[0];
      if (!upload || busy) return;
      if (upload.size > 8_000_000) { report('Selecione um PDF de até 8 MB.'); return; }
      run(async () => {
        const body = new FormData();
        body.append('file',upload);
        const {id} = await request(jobs+'?modelo='+encodeURIComponent(form.elements.model.value),'POST',body);
        await refreshJobs();
        await openJob(id,upload);
      });
    };
    list.onclick = event => {
      if (event.target.dataset.job) run(() => openJob(event.target.dataset.job));
    };
    refreshJobs();
  }

  async function applyReading(upload, selectedModel, {pages, pendingPages: unreadPages, pageMethods: methods}) {
    const result = classifyPdfPages(pages,selectedModel);
    model = result.model;
    if (result.properties.length > 1000) throw Error('O PDF tem mais de 1.000 imóveis candidatos. Divida o arquivo.');
    file = upload;
    pendingPages = unreadPages;
    pageMethods = methods;
    rows = result.properties.map(row => ({...row, selected:!row.reviewAvailability}));
    await ensurePdfCodes(rows);
    if (model === 'units' || model === 'sales') {
      const counts = new Map();
      for (const {data,unitIdentity} of rows) {
        if (unitIdentity) counts.set(data.code,(counts.get(data.code) ?? 0)+1);
      }
      for (const row of rows) {
        if (row.unitIdentity && counts.get(row.data.code) > 1) {
          row.duplicateUnit = true;
          row.selected = false;
        }
      }
    }
    rows.forEach(row => applyPdfTitleSuggestions(row.data));
    if (!isCurrent()) return;
    information = result.information;
    source = '';
    edit();
  }

  async function loadCorrections(upload) {
    if (!upload || busy) return;
    if (!/\.xlsx$/i.test(upload.name) || upload.size > 8_000_000) {
      report('Selecione o Excel corrigido (.xlsx) de até 8 MB.'); return;
    }
    busy = true;
    const controls = [...app.querySelectorAll('input,select,textarea,button')];
    controls.forEach(control => { control.disabled = true; });
    try {
      const corrected = pdfCorrections(await excel(upload),rows,columns);
      await ensurePdfCodes(corrected.rows);
      corrected.rows.forEach(row => applyPdfTitleSuggestions(row.data));
      if (!isCurrent()) return;
      rows = corrected.rows;
      source = corrected.source || source;
      if (!file) { file = upload; information = []; model = 'generic'; }
      edit();
      report('Excel carregado: '+rows.length+' linha(s). Confira as pendências antes de importar.');
    } catch (error) { if (isCurrent()) report(error.message); }
    finally { busy = false; controls.forEach(control => { control.disabled = false; }); }
  }

  function documentUrl(panel) {
    const url = URL.createObjectURL(new Blob([file],{type:'application/pdf'}));
    const cleanup = new MutationObserver(() => {
      if (panel.isConnected) return;
      cleanup.disconnect();
      URL.revokeObjectURL(url);
    });
    cleanup.observe(app,{childList:true});
    return url;
  }

  function edit() {
    const previousGrid = app.querySelector('.pdf-grid');
    const scrollPosition = {top:previousGrid?.scrollTop ?? 0,left:previousGrid?.scrollLeft ?? 0};
    const readingLabels = {digital:'Texto do PDF',tesseract:'OCR Tesseract',gocr:'OCR GOCR'};
    const reading = page => readingLabels[pageMethods[page-1]] ?? '';
    const body = rows.map((row,index) => '<tr data-row="'+index+'"><td data-label="Incluir"><input type="checkbox" data-field="selected" ' +
      (row.selected ? 'checked ' : '') + 'aria-label="Incluir registro '+(index+1)+'"></td><td><button type="button" class="pdf-delete" title="Excluir linha" data-delete-row aria-label="Excluir registro '+(index+1)+'"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></svg></button></td><td class="pdf-row-review"></td><td>' +
      (row.page ? '<details><summary>Pág. '+row.page+'</summary>'+
        '<p class="muted">'+reading(row.page)+'</p><pre>'+escape(row.text)+'</pre></details>' : 'Manual') + '</td>' +
      columns.map(([key,label,limit]) => {
        const attributes = ' data-field="'+key+'" maxlength="'+limit+'" aria-label="'+label+' do registro '+(index+1)+'"';
        const value = escape(row.data[key]);
        const cell = '<td data-label="'+label+'">';
        if (key === 'zone') return cell+zoneSelect(row.data.zone,attributes)+'</td>';
        return key === 'notes' ? cell+'<textarea rows="2"'+attributes+'>'+value+'</textarea></td>' :
          cell+'<input'+attributes+' value="'+value+'"></td>';
      }).join('') + '</tr>').join('');
    shell('<form id="pdf-review"><section class="box"><h3>'+escape(file.name)+'</h3>' +
      '<label>Origem dos códigos<input name="source" required maxlength="100" value="'+escape(source)+'"></label>' +
      '<label><input type="checkbox" name="pricesOnly"'+(pricesOnly ? ' checked' : '')+'> Atualizar apenas os preços de imóveis existentes</label>' +
      (pendingPages.length ? '<p class="notice" role="status">Páginas sem leitura automática: ' +
        escape(pendingPages.join(', ')) + '. Confira o PDF original e adicione os registros dessas páginas antes de importar.</p>' : '') +
      '<p class="muted">Use a mesma origem e os mesmos códigos do cadastro anterior.</p>' +
      ((model === 'kallas' || model === 'catalog') ? '<p class="notice">Catálogo com múltiplos empreendimentos. Cada metragem e preço corresponde a uma opção de empreendimento. ' +
      'Os códigos ausentes são gerados automaticamente. Confira a cidade. Entrega, endereço e vagas estão nas observações internas. ' +
      'Áreas em intervalo precisam de conferência. Os preços são valores a partir de.</p>' : '') +
      (model === 'sales' ? '<p class="notice">Tabela comercial. Unidades vendidas, reservadas ou indisponíveis começam desmarcadas. Preencha a cidade e confirme a validade dos preços e a disponibilidade.</p>' : '') +
      (model === 'market-report' ? '<p class="notice">O PDF apresenta preços médios por m². Consulte os trechos informativos abaixo.</p>' : '') +
      (model === 'units' ? '<p class="notice">Os preços promocionais preenchem a coluna Preço. Unidades repetidas começam desmarcadas. Compare as páginas e selecione a oferta correta para cada unidade.</p>' : '') +
      '<p class="muted">Confirme os campos sugeridos. Use Excluir para tirar uma linha da grade ou desmarque-a para deixá-la de fora da importação.</p></section>' +
      '<section class="box"><h3>Corrigir no Excel</h3><div class="row"><button type="button" class="alt" id="pdf-export">Exportar para Excel</button><label>Carregar Excel corrigido<input id="pdf-corrected" type="file" accept=".xlsx"></label></div><p class="muted">Edite a aba Imóveis e salve como .xlsx. Ao carregar, a planilha substitui esta grade. A gravação acontece somente após a conferência.</p></section>' +
      '<h3>Imóveis candidatos</h3><p id="pdf-review-summary" role="status"></p><p class="muted">Códigos ausentes são gerados automaticamente. Confira a cidade sugerida ou preencha se estiver em branco. Pendências de publicação não impedem salvar como rascunho.</p>' +
      '<div class="workspace-sections pdf-view-switch" hidden><button type="button" class="alt" data-pdf-view="document" aria-pressed="false">Documento</button>'+
      '<button type="button" class="alt" data-pdf-view="data" aria-pressed="true">Dados extraídos</button></div>'+
      '<div class="pdf-review-split" data-pdf-view="data"><div class="pdf-document" hidden></div><div class="pdf-review-rows"><div class="pdf-scrollbar" tabindex="0" role="region" aria-label="Rolar colunas da grade"><div></div></div><div class="box table pdf-grid" tabindex="0" role="region" aria-label="Grade de imóveis"><table><thead><tr><th>Incluir</th><th>Ações</th><th>Revisão</th><th>Origem no PDF</th>' +
      columns.map(([,label])=>'<th>'+label+'</th>').join('')+'</tr></thead><tbody>' +
      (body || '<tr><td colspan="15">Nenhum imóvel sugerido. Use um trecho abaixo ou adicione uma linha.</td></tr>') +
      '</tbody></table></div></div></div><div class="row"><button type="button" class="alt" id="pdf-back">Trocar PDF</button>' +
      '<button type="button" class="alt" id="pdf-add">Adicionar linha</button><button id="pdf-check">Conferir antes de importar</button></div></form>' +
      '<details class="box pdf-information"><summary>Trechos informativos ('+information.length+')</summary>' +
      (information.length ? information.map((item,index)=>'<div class="pdf-fragment"><p class="muted">Página '+item.page+'</p><pre>'+
        escape(item.text)+'</pre><button type="button" class="alt" data-promote="'+index+'">Usar na grade</button></div>').join('') :
        '<p>Nenhum trecho separado.</p>') + '</details>');
    const form = app.querySelector('#pdf-review');
    const documentPanel = form.querySelector('.pdf-document');
    if (/\.pdf$/i.test(file.name)) {
      const url = documentUrl(documentPanel);
      documentPanel.hidden = false;
      const switcher = form.querySelector('.pdf-view-switch');
      switcher.hidden = false;
      const buttons = [...switcher.querySelectorAll('button')];
      for (const button of buttons) button.onclick = () => {
        for (const item of buttons) item.setAttribute('aria-pressed',String(item===button));
        form.querySelector('.pdf-review-split').dataset.pdfView = button.dataset.pdfView;
        resizeScroll();
      };
      documentPanel.innerHTML = '<a class="btn alt" target="_blank" rel="noopener noreferrer" href="'+url+'">Abrir PDF original</a>'+
        '<iframe title="PDF original" loading="lazy" src="'+url+'"></iframe>';

    }
    app.querySelector('#pdf-corrected').onchange = event => loadCorrections(event.target.files[0]);
    app.querySelector('#pdf-export').onclick = async () => {
      if (busy) return;
      busy = true;
      const button = app.querySelector('#pdf-export');
      button.disabled = true;
      try {
        await ensurePdfCodes(rows);
        if (!isCurrent()) return;
        rows.forEach(row => { row.exchangeId ||= crypto.randomUUID(); });
        updateIssues();
        const bytes = pdfWorkbook(rows,information,columns,source);
        const url = URL.createObjectURL(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
        const anchor = Object.assign(document.createElement('a'),{href:url,download:'revisao-'+file.name.replace(/\.[^.]+$/,'')+'.xlsx'});
        anchor.click();
        setTimeout(()=>URL.revokeObjectURL(url),1000);
        report('Excel exportado. Corrija a aba Imóveis e use Carregar Excel corrigido.');
      } catch (error) { if (isCurrent()) report(error.message); }
      finally { busy = false; button.disabled = false; }
    };
    const grid = app.querySelector('.pdf-grid'), scrollbar = app.querySelector('.pdf-scrollbar');
    const resizeScroll = () => { scrollbar.firstElementChild.style.width = grid.querySelector('table').scrollWidth+'px'; };
    scrollbar.onscroll = () => { if (grid.scrollLeft !== scrollbar.scrollLeft) grid.scrollLeft = scrollbar.scrollLeft; };
    grid.onscroll = () => { if (scrollbar.scrollLeft !== grid.scrollLeft) scrollbar.scrollLeft = grid.scrollLeft; };
    scrollObserver = new ResizeObserver(resizeScroll);
    scrollObserver.observe(grid);
    resizeScroll();
    grid.scrollTop = scrollPosition.top;
    grid.scrollLeft = scrollbar.scrollLeft = scrollPosition.left;
    function updateIssues() {
      const active = rows.filter(row => row.selected);
      const previews = prepare(active.map(row => pdfRowCells(row.data,mapping)),mapping,[],source);
      let needsReview = 0;
      rows.forEach((row,index) => {
        const preview = row.selected ? previews[active.indexOf(row)] : null;
        const issues = [];
        if (preview?.status === 'Revisar') issues.push(preview.note);
        const missing = ['kind','city','price'].filter(key => !String(row.data[key] ?? '').trim() ||
          (key === 'price' && Number(String(row.data[key]).replace(/R\$|[.\s]/g,'').replace(',','.')) === 0));
        const hasLocationCity = /\s+-\s+[^/]+(?:\/\s*[A-Z]{2})?$/i.test(row.data.location ?? '');
        if (hasLocationCity && missing.includes('city')) missing.splice(missing.indexOf('city'),1);
        if (missing.length) issues.push('Para publicar: '+missing.map(key => columns.find(column => column[0] === key)[1]).join(', '));
        if (!row.data.size && /\d+\s+a\s+\d+.*m[²2]/i.test(row.text ?? '')) issues.push('Conferir área: intervalo no PDF');
        if (row.selected && issues.length) needsReview++;
        const tr = grid.querySelector('[data-row="'+index+'"]');
        tr.querySelector('.pdf-row-review').innerHTML = !row.selected ? '<span class="muted">'+(row.duplicateUnit ? 'Unidade repetida no PDF' : row.reviewAvailability ? 'Conferir disponibilidade' : 'Fora da importação')+'</span>' :
          issues.length ? '<span class="pdf-review-badge">Revisar</span><ul>'+issues.map(issue => '<li>'+escape(issue)+'</li>').join('')+'</ul>' : '<span class="pdf-ready">Pronto para conferir</span>';
        tr.querySelectorAll('[data-field]').forEach(input => {
          const key = input.dataset.field;
          const label = columns.find(column => column[0] === key)?.[1];
          input.classList.toggle('pdf-needs-review',Boolean(row.selected && (missing.includes(key) ||
            (key === 'size' && issues.some(issue => issue.startsWith('Conferir área'))) ||
            (label && preview?.status === 'Revisar' && preview.note.toLowerCase().includes(label.toLowerCase())))));
          if (key === 'code') input.value = row.data.code ?? '';
          if (key === 'code') input.title = row.generatedCode ? 'Código gerado automaticamente; você pode editar.' : '';
        });
      });
      app.querySelector('#pdf-review-summary').textContent = active.length+' selecionado(s) · '+needsReview+' com pendências para revisar';
    }
    updateIssues();
    form.oninput = event => {
      if (event.target.name === 'source') source = event.target.value;
      if (event.target.name === 'pricesOnly') pricesOnly = event.target.checked;
      const row = event.target.closest('tr[data-row]');
      if (!row) return;
      const item = rows[Number(row.dataset.row)];
      const key = event.target.dataset.field;
      if (key === 'selected') item.selected = event.target.checked;
      else if (key) { item.data[key] = event.target.value; if (key === 'code') item.generatedCode = false; }
      updateIssues();
    };
    form.onclick = event => {
      const button = event.target.closest('[data-delete-row]');
      if (!button || busy) return;
      const index = Number(button.closest('tr[data-row]').dataset.row);
      rows.splice(index, 1);
      edit();
      const nextIndex = Math.min(index, rows.length - 1);
      const next = rows.length ? app.querySelector('tr[data-row="'+nextIndex+'"] [data-delete-row]') : app.querySelector('#pdf-add');
      next?.focus();
      report('Linha removida da revisão.');
    };
    app.querySelector('#pdf-back').onclick = () => { if (!busy && window.confirm('Trocar o PDF e descartar a revisão atual?')) choose(); };
    async function insert(item) {
      if (busy) return;
      if (rows.length >= 1000) { report('O limite desta revisão é 1.000 linhas.'); return; }
      busy = true;
      try {
        rows.push({...item,selected:true});
        await ensurePdfCodes(rows);
        applyPdfTitleSuggestions(rows[rows.length-1].data);
        if (!isCurrent()) return;
        edit();
        app.querySelector('tr[data-row="'+(rows.length-1)+'"] input[data-field="code"]').focus();
      } catch (error) { if (isCurrent()) report(error.message); }
      finally { busy = false; }
    }
    app.querySelector('#pdf-add').onclick = () => insert({data:{}});
    app.querySelector('.pdf-information').onclick = event => {
      const button = event.target.closest('[data-promote]');
      if (!button || busy) return;
      const item = information[Number(button.dataset.promote)];
      insert({...item,data:readPdfBlock(item.text)});
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (busy) return;
      source = form.elements.source.value.trim();
      const selected = rows.filter(row => row.selected);
      if (!selected.length || !source) { report('Informe a origem e selecione os imóveis que serão conferidos.'); return; }
      const controls = [...app.querySelectorAll('#pdf-review input, #pdf-review textarea, #pdf-review select, #pdf-review button, [data-promote]')];
      busy = true;
      controls.forEach(control => { control.disabled = true; });
      try {
        await ensurePdfCodes(rows);
        if (!isCurrent()) return;
        updateIssues();
        const cells = selected.map(row => pdfRowCells(row.data,mapping));
        const codes = [...new Set(cells.map(cell => cell[0].trim()).filter(code => code.length && code.length <= 80))];
        const prior = await request(endpoint+'/conferencia','POST',{source,codes});
        if (!isCurrent()) return;
        review((pricesOnly ? preparePriceUpdates : prepare)(cells,mapping,prior,source), selected);
      } catch (error) { if (isCurrent()) report(error.message); }
      finally { busy = false; controls.forEach(control => { control.disabled = false; }); }
    };
  }

  function review(preview, selected) {
    const valid = preview.filter(row => row.status === 'Criar' || row.status === 'Atualizar');
    const hasErrors = preview.some(row => row.status === 'Revisar');
    const eligible = preview.map((entry,index) => ({entry,row:selected[index]}))
      .filter(({entry}) => entry.status !== 'Revisar');
    const labels = new Map(eligible.map(({entry,row},index) => [row,{index,entry}]));
    const photosByEntry = new Map();
    const canAnalyze = !pricesOnly && !hasErrors && eligible.length && /\.pdf$/i.test(file.name);
    shell('<p>'+escape(file.name)+' · '+escape(source)+'</p>' +
      importReviewTable(preview,escape,'Página',(_,index)=>selected[index].page ?? 'Manual')+
      (hasErrors ? '<p>Volte à grade para corrigir ou desmarcar as linhas em revisão.</p>' : '') +
      (canAnalyze ? '<section class="box" id="pdf-photo-review"><h3>Fotos do PDF</h3>'+
        '<button type="button" class="alt" id="pdf-analyze-photos">Analisar fotos e sugerir imóveis</button>'+
        '<p role="status" id="pdf-photo-status"></p><div class="thumb-grid" id="pdf-photo-cards"></div></section>' : '')+
      '<div class="row"><button type="button" class="alt" id="pdf-edit">Voltar à grade</button>' +
      '<button type="button" id="pdf-confirm"></button></div>');
    bindReviewFilters(app,preview);
    const back = app.querySelector('#pdf-edit');
    const confirm = app.querySelector('#pdf-confirm');
    const analyze = app.querySelector('#pdf-analyze-photos');
    const cards = app.querySelector('#pdf-photo-cards');
    const status = app.querySelector('#pdf-photo-status');
    let loading = false, invalidPhotos = false;
    const updates = () => [...new Set([...valid,...photosByEntry.keys()])];
    function updateButton() {
      confirm.disabled = hasErrors || !updates().length || loading || invalidPhotos;
      confirm.textContent = (pricesOnly ? 'Atualizar preços de ' : 'Confirmar ')+updates().length+' imóvel(is)';
    }
    updateButton();
    back.onclick = edit;
    if (analyze) analyze.onclick = async () => {
      loading = analyze.disabled = true;
      updateButton();
      status.textContent = 'Lendo as imagens e suas posições no PDF…';
      try {
        const body = new FormData();
        body.append('file',file);
        const {images,layouts} = await request(endpoint+'/pdf/imagens?layout=true','POST',body);
        if (!isCurrent() || !cards.isConnected) return;
        const suggestions = suggestPdfPhotos(images,layouts,rows);
        const original = images.length ? documentUrl(cards) : '';
        status.textContent = images.length ? 'Confira a página e confirme o imóvel de destino de cada foto.' :
          'Nenhuma imagem incorporada foi encontrada.';
        const options = eligible.map(({entry},index) => '<option value="'+index+'">'+
          escape(entry.data.code+' · '+entry.data.title)+'</option>').join('');
        cards.innerHTML = suggestions.map(({image,row,evidence},index) => {
          const target = labels.get(row);
          const type = image.contentType === 'image/jpeg' ? 'image/jpeg' : 'image/png';
          return '<article class="thumb-card"><img alt="Foto '+(index+1)+' da página '+escape(image.page)+
            '" loading="lazy" src="data:'+type+';base64,'+escape(image.base64)+'"><p>Página '+escape(image.page)+' · <a target="_blank" rel="noopener noreferrer" href="'+original+'#page='+Number(image.page)+'">Abrir no PDF</a></p>'+
            (target ? '<p>Sugestão: '+escape(target.entry.data.title)+' · '+escape(evidence)+'</p>'+
              '<button type="button" class="alt" data-suggested="'+target.index+'">Usar sugestão</button>' :
              '<p>Escolha o imóvel após conferir o PDF.</p>')+
            '<label>Destino da foto '+(index+1)+'<select data-image="'+index+'"><option value="">Ignorar foto</option>'+
            options+'</select></label></article>';
        }).join('');
        function collect() {
          photosByEntry.clear();
          for (const select of cards.querySelectorAll('select')) {
            if (!select.value) continue;
            const entry = eligible[Number(select.value)].entry;
            const photos = photosByEntry.get(entry) ?? [];
            photos.push(images[Number(select.dataset.image)].base64);
            photosByEntry.set(entry,photos);
          }
          const selected = [...photosByEntry.values()];
          const bytes = selected.flat().reduce((size,base64) =>
            size+base64.length*3/4-(base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0),0);
          invalidPhotos = selected.some(photos => photos.length > 5) || bytes > 8_000_000;
          status.textContent = invalidPhotos ? 'Selecione até cinco fotos por imóvel e 8 MB de fotos no lote.' :
            'Confira a página e confirme o imóvel de destino de cada foto.';
          updateButton();
        }
        cards.onchange = collect;
        cards.onclick = event => {
          if (event.target.dataset.suggested === undefined) return;
          event.target.closest('article').querySelector('select').value = event.target.dataset.suggested;
          collect();
        };
        analyze.hidden = true;
      } catch (error) {
        status.textContent = error.message;
        analyze.disabled = false;
      } finally {
        loading = false;
        updateButton();
      }
    };
    confirm.onclick = async () => {
      confirm.disabled = back.disabled = true;
      const controls = [...(cards?.querySelectorAll('button,select') ?? []), ...(analyze ? [analyze] : [])];
      controls.forEach(control => { control.disabled = true; });
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let binary = '';
        for (let offset = 0; offset < bytes.length; offset += 16384)
          binary += String.fromCharCode(...bytes.subarray(offset, offset+16384));
        const result = await request(endpoint+'/confirmacao','POST',{
          source,filename:file.name,originalFile:btoa(binary),pricesOnly,rows:updates().map(entry => ({
            id:entry.id,data:entry.data,photos:photosByEntry.get(entry),photosOnly:entry.status === 'Sem alteração'
          }))
        });
        if (isCurrent()) choose(pricesOnly ? result.count+' preço(s) atualizado(s).' :
          result.count+' imóvel(is) processado(s). '+(result.photos ? result.photos+' foto(s) vinculada(s). ' : '')+
          'Novos imóveis ficam em rascunho.');
      } catch (error) {
        if (isCurrent()) report(error.message);
        back.disabled = false;
        controls.forEach(control => { control.disabled = false; });
        updateButton();
      }
    };
  }

  choose();
}
