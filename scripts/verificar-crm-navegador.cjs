const assert = require('node:assert/strict');
const {createHmac} = require('node:crypto');
const {chromium} = require('playwright');
function pdfFromObjects(objects) {
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object,index) => {
    const offset = pdf.length;
    pdf += `${index+1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length+1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10,'0')} 00000 n \n`;
  pdf += `trailer\n<< /Root 1 0 R /Size ${objects.length+1} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}
(async () => {
  const base = process.env.IMOVEIS_URL ?? 'http://127.0.0.1:5099';
  const password = process.env.IMOVEIS_ADMIN_PASSWORD;
  assert(password, 'Configure IMOVEIS_ADMIN_PASSWORD.');
  const stamp = Date.now();
  const leadName = 'Contato navegador '+stamp;
  const queueName = 'Contato da fila '+stamp;
  const browser = await chromium.launch({executablePath:process.env.IMOVEIS_CHROMIUM || undefined});
  try {
    const page = await browser.newPage({viewport:{width:1366,height:900}});
    await page.goto(new URL('/admin',base).href);
    await page.locator('#login input[name=password]').fill(password);
    await page.getByRole('button',{name:'Entrar',exact:true}).click();
    await page.getByRole('link',{name:'CRM',exact:true}).click();
    await page.getByText('Novo contato',{exact:true}).click();
    const form = page.locator('#lead-new');
    await form.locator('[name=name]').fill(leadName);
    await form.locator('[name=assignedTo]').selectOption({label:'admin'});
    await form.getByRole('searchbox').fill('LEG-1');
    await form.getByRole('button',{name:'Buscar imóvel'}).click();
    await form.locator('[name=propertyId]').selectOption({label:'LEG-1 · Casa anterior'});
    await form.getByRole('button',{name:'Adicionar contato'}).click();
    const lead = page.locator('.crm-lead').filter({hasText:leadName});
    await lead.waitFor();
    await lead.locator('[name=status]').selectOption('visit');
    await lead.getByRole('button',{name:'Salvar'}).click();
    await lead.getByText('Histórico de atendimento').click();
    await lead.locator('ol').getByText(/Visita/).waitFor();
    const fixture = await page.request.post(base+'/api/admin/crm/leads',{
      headers:{'X-Imoveis-Action':'1'},
      data:{name:queueName,phone:'(11) 99999-1234',status:'new',
        propertyId:'00000000-0000-4000-8000-000000000071'}
    });
    assert.equal(fixture.status(),201);
    const filters = page.locator('#crm-filters');
    await filters.locator('[name=queue]').selectOption('true');
    await filters.getByRole('button',{name:'Aplicar filtros'}).click();
    await page.locator('.crm-inbox-item').filter({hasText:queueName}).click();
    const queued = page.locator('.crm-lead').filter({hasText:queueName});
    await queued.getByText('Chegou agora').waitFor();
    assert.equal(await lead.count(),0);
    const whatsapp = new URL(await queued.getByRole('link',{name:'WhatsApp'}).getAttribute('href'));
    assert.equal(whatsapp.pathname,'/5511999991234');
    assert.match(whatsapp.searchParams.get('text'),/LEG-1/);
    await filters.locator('[name=queue]').selectOption('false');
    await filters.getByRole('searchbox').fill(leadName);
    await filters.getByRole('button',{name:'Aplicar filtros'}).click();
    await lead.waitFor();
    assert.equal(await queued.count(),0);
    for (const width of [1366,768,390]) {
      await page.setViewportSize({width,height:900});
      const dimensions = await page.evaluate(() => [document.documentElement.scrollWidth,innerWidth]);
      assert(dimensions[0] <= dimensions[1], 'CRM com rolagem horizontal em '+width+' px');
      await lead.getByRole('button',{name:'Salvar'}).scrollIntoViewIfNeeded();
      assert(await lead.getByRole('button',{name:'Salvar'}).isVisible());
      console.log('Chromium: CRM utilizável em '+width+' px.');
    }
    const photoHome = await page.request.post(base+'/api/admin/imoveis',{
      headers:{'X-Imoveis-Action':'1'},
      data:{code:'FOTO-'+Date.now(),source:'Playwright',title:'Imóvel para galeria de PDF',kind:'Casa',
        district:'Centro',city:'Cotia',price:450000,bedrooms:2,size:80,status:'Rascunho',version:0}
    });
    assert.equal(photoHome.status(),201);
    const {id:photoHomeId} = await photoHome.json();
    await page.goto(new URL('/#editar/'+photoHomeId,base).href);
    await page.getByRole('button',{name:'Fotos',exact:true}).click();
    await page.getByText('Adicionar fotos de um PDF',{exact:true}).click();
    const drawing = 'q 100 0 0 100 0 0 cm /Im0 Do Q BT /F1 12 Tf 10 160 Td (Tabela de imoveis) Tj ET';
    const image = 'FF000000FF000000FFFFFFFF>';
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /XObject << /Im0 5 0 R >> /Font << /F1 6 0 R >> >> /Contents 4 0 R >>',
      `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`,
      `<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length ${image.length} >>\nstream\n${image}\nendstream`,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
    ];
    const pdf = pdfFromObjects(objects);
    await page.getByLabel('PDF de origem').setInputFiles({name:'fotos.pdf',mimeType:'application/pdf',buffer:Buffer.from(pdf)});
    await page.getByRole('img',{name:'Imagem extraída da página 1'}).evaluate(img => img.decode());
    await page.getByRole('button',{name:'Adicionar à galeria'}).click();
    await page.locator('#gallery [data-photo] img').evaluate(img => img.decode());
    assert.equal(await page.locator('#gallery [data-photo]').count(),1);
    console.log('Chromium: imagem extraída de PDF, conferida pela página e anexada ao imóvel.');
    await page.goto(new URL('/#pdf',base).href);
    const jobName = 'lote-'+stamp+'.pdf';
    await page.getByLabel('Arquivo PDF').setInputFiles({name:jobName,mimeType:'application/pdf',buffer:Buffer.from(pdf)});
    const [created] = await Promise.all([
      page.waitForResponse(response => response.url().includes('/pdf/lotes?modelo=') && response.request().method()==='POST'),
      page.getByRole('button',{name:'Extrair texto'}).click()
    ]);
    assert.equal(created.status(),202);
    await page.goto(new URL('/admin',base).href);
    await page.goto(new URL('/#pdf',base).href);
    await page.getByRole('listitem').filter({hasText:jobName}).getByRole('button',{name:'Abrir lote'}).click();
    await page.getByRole('heading',{name:jobName,exact:true}).waitFor();
    console.log('Chromium: lote persistido e retomado com o PDF original.');
    const associationSource = 'Fotos sugeridas '+stamp;
    const photoCodes = ['PIC-'+stamp+'-1','PIC-'+stamp+'-2'];
    const content = [
      'BT /F1 12 Tf 20 380 Td (Codigo | Titulo | Preco) Tj ET',
      'BT /F1 12 Tf 20 350 Td ('+photoCodes[0]+' | Casa Norte | 450000) Tj ET',
      'q 100 0 0 60 20 273 cm /Im0 Do Q',
      'BT /F1 12 Tf 20 150 Td ('+photoCodes[1]+' | Casa Sul | 520000) Tj ET',
      'q 100 0 0 60 20 73 cm /Im1 Do Q'
    ].join('\n');
    const association = pdfFromObjects([
      ...objects.slice(0,2),
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 400] /Resources << /XObject << /Im0 5 0 R /Im1 7 0 R >> /Font << /F1 6 0 R >> >> /Contents 4 0 R >>',
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      ...objects.slice(4),
      objects[4].replace(image,'000000FF00FF00FFFF000000>')
    ]);
    page.once('dialog',dialog => dialog.accept());
    await page.getByRole('button',{name:'Trocar PDF'}).click();
    await page.getByLabel('Arquivo PDF').setInputFiles({name:'duas-fotos.pdf',mimeType:'application/pdf',buffer:association});
    await page.getByRole('button',{name:'Extrair texto'}).click();
    await page.getByLabel('Origem dos códigos').fill(associationSource);
    await page.getByRole('button',{name:'Conferir antes de importar'}).click();
    await page.getByRole('button',{name:'Analisar fotos e sugerir imóveis'}).click();
    const suggestions = page.locator('#pdf-photo-cards article');
    await suggestions.filter({hasText:'Sugestão: Casa Norte'}).getByRole('button',{name:'Usar sugestão'}).click();
    const south = suggestions.filter({hasText:'Sugestão: Casa Sul'});
    await south.getByRole('button',{name:'Usar sugestão'}).waitFor();
    assert.equal(await south.getByRole('combobox').inputValue(),'');
    await page.getByRole('button',{name:'Confirmar 2 imóvel(is)',exact:true}).click();
    await page.getByText(/1 foto\(s\) vinculada/).waitFor();
    const [north,southHome] = await Promise.all(photoCodes.map(code =>
      page.request.get(base+'/api/admin/imoveis?q='+encodeURIComponent(code)).then(response => response.json())
        .then(homes => homes.find(home => home.data.code===code))));
    assert.equal(north.photos.length,1);
    assert.equal(southHome.photos.length,0);
    const attachOnly = await page.request.post(base+'/api/admin/importacoes/confirmacao',{
      headers:{'X-Imoveis-Action':'1'},
      data:{source:associationSource,filename:'duas-fotos.pdf',originalFile:association.toString('base64'),
        rows:[{id:southHome.id,data:southHome.data,photosOnly:true,
          photos:['iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+jfcAAAAASUVORK5CYII=']}]}
    });
    assert.equal(attachOnly.status(),200);
    const updatedSouth = await page.request.get(base+'/api/admin/imoveis/'+southHome.id).then(response => response.json());
    assert.equal(updatedSouth.photos.length,1);
    assert.equal(updatedSouth.data.version,southHome.data.version);

    console.log('Chromium: duas sugestões posicionais na mesma página e apenas a escolha confirmada persistida.');


    await page.goto(new URL('/admin/importacoes',base).href);
    await page.getByRole('link',{name:'Configurar canais de publicação'}).click();
    await page.getByRole('heading',{name:'Publicar imóveis na OLX (VRSync)'}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Canais de publicação'}).getAttribute('aria-pressed'),'true');
    const syncPanel = page.locator('#catalog-sync');
    const demoName = 'Conector navegador '+stamp;
    await syncPanel.getByLabel('Origem do catálogo').fill(demoName);
    await syncPanel.getByLabel('Tipo de conector').selectOption('demo');
    await syncPanel.getByRole('button',{name:'Cadastrar conector'}).click();
    const demo = syncPanel.locator('details').filter({hasText:demoName});
    await demo.getByRole('button',{name:'Gerar lote simulado'}).click();
    await demo.getByRole('button',{name:'Executar lote agora'}).click();
    for (let attempt=0;attempt<20;attempt++) {
      const response=await page.request.get(base+'/api/admin/integracoes/sincronizacao');
      const connector=(await response.json()).find(item=>item.name===demoName);
      if (connector.appliedRevision===1) break;
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    await syncPanel.getByRole('button',{name:'Atualizar resultados'}).click();
    await demo.locator('summary').click();
    await demo.getByText(/1 criado/).waitFor();
    const wa = page.locator('#whatsapp-cloud-settings');
    await wa.getByLabel('ID do telefone').fill('1000000001');
    await wa.getByLabel('Versão Graph').fill('v25.0');
    await wa.getByLabel('Modelo aprovado sem variáveis').fill('primeiro_contato');
    await wa.getByLabel('Segredo do app').fill('segredo-ficticio-navegador');
    await wa.getByLabel('Token de acesso').fill('token-ficticio-navegador');
    await wa.getByLabel('Token de verificação do webhook').fill('verificacao-ficticia-navegador');
    await wa.getByLabel('Ativar canal').check();
    await wa.getByRole('button',{name:'Salvar WhatsApp Cloud'}).click();
    await wa.getByText('WhatsApp Cloud salvo.').waitFor();
    assert.equal(await wa.getByLabel('Token de acesso').inputValue(),'');
    const incomingName='Contato Cloud navegador '+stamp;
    const incomingMessage='Gostaria de saber mais sobre o imóvel.';
    const incomingPhone='55119888'+String(stamp).slice(-5);
    const webhook=JSON.stringify({object:'whatsapp_business_account',entry:[{changes:[{field:'messages',value:{
      metadata:{phone_number_id:'1000000001'},contacts:[{wa_id:incomingPhone,profile:{name:incomingName}}],
      messages:[{type:'text',from:incomingPhone,id:'wamid.browser.'+stamp,text:{body:incomingMessage}}]
    }}]}]});
    const signature=createHmac('sha256','segredo-ficticio-navegador').update(webhook).digest('hex');
    const receipt=await page.request.post(base+'/integracoes/whatsapp/webhook',{
      headers:{'Content-Type':'application/json','X-Hub-Signature-256':'sha256='+signature},data:webhook
    });
    assert.equal(receipt.status(),200);
    await page.goto(new URL('/#crm',base).href);
    await page.locator('.crm-inbox-item').filter({hasText:incomingName}).click();
    const waLead=page.locator('.crm-lead').filter({hasText:incomingName});
    await waLead.getByText('Conversas do WhatsApp Cloud',{exact:true}).click();
    await waLead.getByText(incomingMessage,{exact:true}).waitFor();
    await page.goto(new URL('/#configuracoes?secao=canais',base).href);



    const feed = page.locator('#olx-feed');
    await feed.locator('[name=origin]').fill('https://imoveis.demo.test');
    await feed.locator('[name=contactName]').fill('Contato de homologação');
    await feed.locator('[name=email]').fill('portal@example.test');
    await feed.locator('[name=phone]').fill('11999991234');
    await feed.getByRole('button',{name:'Salvar configuração'}).click();
    await page.getByText('Configuração salva.',{exact:true}).waitFor();
    const callback = page.locator('#olx-callback');
    await callback.getByText('Retorno de publicação',{exact:true}).click();
    await callback.getByRole('button',{name:'Gerar chave de retorno'}).click();
    await callback.getByText('Chave criada. Copie para a integração.').waitFor();
    assert.match(await callback.getByRole('textbox',{name:/Chave de retorno/}).inputValue(),/^[0-9A-F]{64}$/);
    page.once('dialog',dialog => dialog.accept());
    await callback.getByRole('button',{name:'Revogar chave'}).click();
    await callback.getByText('Chave revogada.',{exact:true}).waitFor();
    await page.goto(new URL('/#configuracoes',base).href);
    const theme = page.locator('#template-form select[name=template]');
    await theme.selectOption('boutique');
    await page.locator('#preview-width').selectOption('390');
    const frame = page.frameLocator('#storefront-preview');
    await frame.locator('body[data-estate-template=boutique]').waitFor();
    await page.locator('#hero-source').selectOption('upload');
    await page.locator('#hero-file').setInputFiles({name:'hero.png',mimeType:'image/png',
      buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGMUi6hgYGBgYmBgYGBgAAAKkADqFPYWGgAAAABJRU5ErkJggg==','base64')});
    await page.locator('#hero-save').click();
    await page.locator('#hero-status').getByText('Imagem salva como rascunho.').waitFor();
    await frame.locator('.estate-hero:not(.estate-hero-plain) .estate-banner img').waitFor();
    await page.getByRole('button',{name:'Salvar rascunho',exact:true}).click();
    await page.getByText('Rascunho do modelo salvo.',{exact:true}).waitFor();
    assert.equal(await theme.inputValue(),'boutique');
    await page.getByRole('button',{name:'Menu',exact:true}).click();
    await page.getByRole('button',{name:'Tema escuro',exact:true}).click();
    assert(await page.locator('body.workspace-dark').count());
    await page.setViewportSize({width:1366,height:900});
    await page.getByRole('button',{name:'Recolher menu lateral'}).click();
    assert(await page.locator('body.workspace-sidebar-collapsed').count());
    await page.getByRole('button',{name:'Expandir menu lateral'}).click();
    await page.getByRole('button',{name:'Sair',exact:true}).click();
    await page.getByRole('heading',{name:'Acesso administrativo'}).waitFor();
    assert.equal((await page.request.get(base+'/api/admin/session')).status(),401);
    const docs = await browser.newPage();
    await docs.goto(base+'/docs/catalogo/index.html');
    await docs.locator('.swagger-ui .opblock').first().waitFor();
    const stylesheet = docs.locator('link[rel=stylesheet][href$=estilos]');
    assert(await stylesheet.evaluate(link => link.sheet?.cssRules.length > 0));
    await docs.close();
    console.log('Chromium: prévia real da vitrine, rascunho e tema escuro do painel.');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode=1; });
