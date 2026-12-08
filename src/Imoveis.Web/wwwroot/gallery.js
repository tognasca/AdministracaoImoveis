import {optimizeImage} from './image.js';
import {root, escape, picture, report} from './ui.js';
import {request} from './api.js';

export function mountGallery(home, extracted = []) {
  const section = document.querySelector('#gallery');
  const path = root + '/' + home.id;
  section.innerHTML = '<h3>Galeria do imóvel <span class="chips">' + home.photos.length + ' de 5</span></h3><div class="thumb-grid">' +
    home.photos.map((photo,i) => '<article class="thumb-card" draggable="true" data-photo="'+escape(photo)+'">' + picture(home,photo) + '<div class="row">' +
      (i === 0 ? '<span>Capa</span>' : '<button class="alt" data-cover="' + escape(photo) + '">Usar como capa</button>') +
      (i > 0 ? '<button type="button" class="alt" data-move="'+i+'" data-offset="-1" aria-label="Mover foto '+(i+1)+' para trás">←</button>' : '') +
      (i + 1 < home.photos.length ? '<button type="button" class="alt" data-move="'+i+'" data-offset="1" aria-label="Mover foto '+(i+1)+' para frente">→</button>' : '') +
      '<button class="alt" data-remove="' + escape(photo) + '">Remover</button></div></article>').join('') +
    '</div><p class="muted">Arraste as fotos ou use as setas para reorganizar. A primeira imagem é a capa.</p>' + (home.photos.length < 5 ? '<div class="row"><label>Enviar fotos<input type="file" multiple accept="image/jpeg,image/png,image/webp"></label>' +
      '<label>Tirar foto<input type="file" accept="image/*" capture="environment"></label></div>' +
      '<details id="gallery-pdf"><summary>Adicionar fotos de um PDF</summary>' +
      '<label>PDF de origem<input data-pdf-file type="file" accept=".pdf,application/pdf"></label>' +
      '<p role="status" data-pdf-status></p><div class="thumb-grid" data-pdf-images></div></details>' : '');
  let busy = false;
  const update = async action => {
    if (busy) return;
    busy = true;
    section.querySelectorAll('input,button').forEach(item => item.disabled = true);
    try { await action(); report('Galeria atualizada.'); }
    catch (error) { report(error.message); }
    finally {
      try {
        home.photos = (await request(path)).photos;
        if (document.querySelector('#gallery') === section) mountGallery(home,extracted);
      } catch (error) {
        report(error.message);
        section.querySelectorAll('input,button').forEach(item => item.disabled = false);
        busy = false;
      }
    }
  };
  const reorder = (from,to) => {
    if (busy || from === to || from < 0 || to < 0 || to >= home.photos.length) return;
    const order = [...home.photos];
    const [photo] = order.splice(from,1);
    order.splice(to,0,photo);
    update(() => request(path + '/fotos/ordem','PUT',order));
  };
  let dragged = -1;
  section.ondragstart = event => {
    dragged = home.photos.indexOf(event.target.closest('[data-photo]')?.dataset.photo);
    if (dragged >= 0) event.dataTransfer.setData('text/plain',home.photos[dragged]);
  };
  section.ondragend = () => { dragged = -1; };
  section.ondragover = event => { if (dragged >= 0) event.preventDefault(); };
  section.ondrop = event => {
    if (dragged < 0) return;
    event.preventDefault();
    const target = event.target.closest('[data-photo]')?.dataset.photo;
    reorder(dragged,home.photos.indexOf(target));
    dragged = -1;
  };
  section.onclick = event => {
    const {cover,remove,move,offset,addPdf} = event.target.dataset;
    if (addPdf !== undefined) addExtracted(Number(addPdf));
    if (move !== undefined) reorder(Number(move),Number(move)+Number(offset));
    if (cover) update(() => request(path + '/fotos/' + cover + '/capa', 'PUT'));
    if (remove && confirm('Remover esta foto da galeria?')) update(() => request(path + '/fotos/' + remove, 'DELETE'));
  };
  const pdfSection = section.querySelector('#gallery-pdf');
  function showExtracted() {
    pdfSection.querySelector('[data-pdf-images]').innerHTML = extracted.map((image,index) =>
      '<article class="thumb-card"><img alt="Imagem extraída da página '+escape(image.page)+'" src="data:image/png;base64,'+
      escape(image.base64)+'"><p>Página '+escape(image.page)+'</p><button type="button" class="alt" data-add-pdf="'+index+
      '">Adicionar à galeria</button></article>').join('');
  }
  if (pdfSection && extracted.length) {
    pdfSection.open = true;
    showExtracted();
  }
  function addExtracted(index) {
    const image = extracted[index];
    if (!image) return;
    update(async () => {
      const bytes = Uint8Array.from(atob(image.base64),character => character.charCodeAt(0));
      const body = new FormData();
      body.append('photo',new Blob([bytes],{type:'image/png'}),image.filename);
      await request(path+'/fotos','POST',body);
      extracted = extracted.filter(candidate => candidate !== image);
    });
  }
  section.onchange = async event => {
    if (event.target.matches('[data-pdf-file]')) {
      const pdf = event.target.files[0];
      if (!pdf || busy) return;
      busy = true;
      const controls = [...section.querySelectorAll('input,button')];
      controls.forEach(control => { control.disabled = true; });
      extracted = [];
      showExtracted();
      const status = pdfSection.querySelector('[data-pdf-status]');
      status.textContent = 'Extraindo imagens…';
      try {
        const body = new FormData();
        body.append('file',pdf);
        const result = await request('/api/admin/importacoes/pdf/imagens','POST',body);
        extracted = result.images;
        showExtracted();
        status.textContent = extracted.length ? 'Confira a página de origem antes de adicionar ao imóvel.' :
          'Nenhuma imagem incorporada foi encontrada.';
      } catch (error) { status.textContent = error.message; }
      finally {
        controls.forEach(control => { control.disabled = false; });
        busy = false;
      }
      return;
    }
    const files = Array.from(event.target.files ?? []);
    if (files.length > 5-home.photos.length) { report('Selecione até ' + (5-home.photos.length) + ' fotos.'); event.target.value=''; return; }
    if (!files.length) return;
    update(async () => {
      for (const file of files) {
        const body = new FormData();
        body.append('photo', await optimizeImage(file), 'foto.webp');
        await request(path + '/fotos', 'POST', body);
      }
    });
  };
}
