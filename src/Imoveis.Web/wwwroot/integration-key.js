import {request} from './api.js';

export function integrationKeyControls(active, subject) {
  return '<div class="row"><button type="button" class="alt" data-key-rotate>'+
    (active ? 'Trocar' : 'Gerar')+' chave '+subject+'</button>'+
    '<button type="button" class="alt" data-key-revoke'+(active ? '' : ' disabled')+'>Revogar chave</button></div>'+
    '<label hidden data-key-label>Chave '+subject+' (exibida uma vez)<input readonly></label>'+
    '<p role="status" data-key-feedback></p>';
}

export function bindIntegrationKey(panel,path,active,subject,responseField) {
  const key = panel.querySelector('[data-key-rotate]');
  const revoke = panel.querySelector('[data-key-revoke]');
  const label = panel.querySelector('[data-key-label]');
  const status = panel.querySelector('[data-key-feedback]');
  async function change(method) {
    key.disabled = revoke.disabled = true;
    try {
      const response = await request(path,method);
      const value = response?.[responseField] ?? '';
      active = method === 'POST';
      label.hidden = !value;
      label.querySelector('input').value = value;
      key.textContent = (active ? 'Trocar' : 'Gerar')+' chave '+subject;
      status.textContent = active ? 'Chave criada. Copie para a integração.' : 'Chave revogada.';
    } catch (error) { status.textContent = error.message; }
    finally {
      key.disabled = false;
      revoke.disabled = !active;
    }
  }
  key.onclick = () => {
    if (!active || confirm('Substituir a chave usada pela integração?')) change('POST');
  };
  revoke.onclick = () => {
    if (confirm('Revogar a chave usada pela integração?')) change('DELETE');
  };
}
