import {request} from './api.js';
import {escape} from './ui.js';

const path = '/api/admin/integracoes/whatsapp';

export async function mountWhatsAppSettings(panel,isCurrent) {
  try {
    const config = await request(path) ?? {};
    if (!isCurrent() || !panel.isConnected) return;
    panel.innerHTML = '<h3>WhatsApp Cloud API</h3>'+
      '<p>Webhook da imobiliária <code>/integracoes/whatsapp/webhook</code></p>'+
      '<form class="grid"><label>ID do telefone<input name="phoneId" inputmode="numeric" required value="'+escape(config.phoneId)+'"></label>'+
      '<label>Versão Graph<input name="graphVersion" required placeholder="v25.0" value="'+escape(config.graphVersion)+'"></label>'+
      '<label>Modelo aprovado sem variáveis<input name="templateName" required value="'+escape(config.templateName)+'"></label>'+
      '<label>Idioma do modelo<input name="templateLanguage" required value="'+escape(config.templateLanguage ?? 'pt_BR')+'"></label>'+
      '<label>Segredo do app<input type="password" name="appSecret" autocomplete="new-password"></label>'+
      '<label>Token de acesso<input type="password" name="accessToken" autocomplete="new-password"></label>'+
      '<label>Token de verificação do webhook<input type="password" name="verifyToken" autocomplete="new-password"></label>'+
      '<label><input type="checkbox" name="enabled"'+(config.enabled?' checked':'')+'> Ativar canal</label>'+
      '<div class="row"><button>Salvar WhatsApp Cloud</button></div></form><p role="status"></p>';
    const form = panel.querySelector('form');
    const status = panel.querySelector('[role=status]');
    form.onsubmit = async event => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(form));
      for (const field of ['appSecret','accessToken','verifyToken'])
        if (!values[field]) delete values[field];
      const button = form.querySelector('button');
      button.disabled = true;
      try {
        await request(path,'PUT',{...values,enabled:form.elements.enabled.checked});
        form.querySelectorAll('input[type=password]').forEach(input=>{ input.value=''; });
        status.textContent = 'WhatsApp Cloud salvo.';
      } catch (error) { status.textContent = error.message; }
      finally { button.disabled = false; }
    };
  } catch (error) { if (isCurrent()) panel.textContent = error.message; }
}

const labels = {received:'Recebida',sending:'Envio solicitado',accepted:'Aceita pela Meta',
  sent:'Enviada',delivered:'Entregue',read:'Lida',failed:'Recusada',unknown:'Entrega a confirmar'};

export function bindWhatsAppConversation(panel,path) {
  panel.ontoggle = () => { if (panel.open) load(); };
  async function load() {
    const display = panel.querySelector('[data-whatsapp-messages]');
    try {
      const data = await request(path);
      display.innerHTML = (data.enabled ? '<button type="button" class="alt" data-send-template>Enviar modelo '+escape(data.template)+'</button>' :
        '<p>Ative o canal em Configurações.</p>')+
        '<p role="status" data-wa-result></p>'+
        (data.messages.length ? '<ol>'+data.messages.map(message =>
          '<li>'+escape(labels[message.state])+' · '+escape(new Date(message.createdAt).toLocaleString('pt-BR'))+
          '<p>'+escape(message.body)+'</p></li>').join('')+'</ol>' : '<p>Nenhuma mensagem registrada.</p>');
      const send = display.querySelector('[data-send-template]');
      if (send) send.onclick = async () => {
        if (!window.confirm('Enviar o modelo aprovado para este contato?')) return;
        send.disabled = true;
        try {
          const {state} = await request(path,'POST',{requestId:crypto.randomUUID()});
          await load();
          const status = display.querySelector('[data-wa-result]');
          if (status) status.textContent = labels[state];
        } catch (error) { display.querySelector('[data-wa-result]').textContent = error.message; }
        finally { send.disabled = false; }
      };
    } catch (error) { display.textContent = error.message; }
  }
}
