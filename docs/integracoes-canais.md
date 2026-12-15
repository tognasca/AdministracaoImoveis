# Operação dos canais de imóveis e WhatsApp

Abra **Configurações → Canais de publicação** como administrador da imobiliária.
Os canais ficam vinculados à empresa do domínio em uso.

## Sincronização de imóveis

Cadastre uma origem com **Fonte simulada** para demonstrar o fluxo sem credenciais.
Escolha o intervalo, clique em **Gerar lote simulado** e aguarde o processamento.
**Executar lote agora** antecipa a execução. Use **Atualizar resultados** para
acompanhar a revisão aplicada e os totais de imóveis criados, atualizados,
preservados por conflito e ausentes no lote.

Para uma fonte externa, cadastre o conector **Lotes JSON** e gere a chave.
O fornecedor ou seu adaptador envia um retrato do catálogo por HTTPS
para `POST /integracoes/sincronizacao/{id}/lotes` com
`Authorization: Bearer CHAVE_DO_CONECTOR`. O script usa Node 24 e lê as
credenciais do ambiente.

```bash
node scripts/enviar-integracao.mjs catalogo lote.json
```

Defina `IMOVEIS_INTEGRATION_ORIGIN`, `IMOVEIS_CONNECTOR_ID` e
`IMOVEIS_INTEGRATION_KEY` no ambiente do adaptador.

```json
{
  "revision": 1,
  "properties": [
    {"code":"A101","title":"Apartamento no Centro","kind":"Apartamento","district":"Centro","city":"Cotia","price":450000,"bedrooms":2,"size":72}
  ]
}
```

Use revisões crescentes e códigos únicos por origem. Cada lote tem até 500
imóveis e 512 KB. O reenvio da mesma revisão e conteúdo retorna HTTP
204. Revisões antigas ou alteradas retornam 409. Entre dois ciclos, o
processador usa o retrato mais recente. Um novo imóvel entra como rascunho.
Se um imóvel já cadastrado tiver dados divergentes ou tiver sido editado
localmente nos campos sincronizados, o código aparece em conflitos e os
dados locais são preservados. Fotos, publicação, locação e notas seguem
sob controle da imobiliária. Imóveis ausentes permanecem no cadastro.
O horário agendado e o lote ficam no PostgreSQL. Um lote interrompido
volta a ser elegível depois que o serviço reinicia.

## Retornos de publicação

O adaptador de um portal converte os retornos aprovados pelo provedor
para o contrato [VRSync](saas-release-checklist.md#contrato-do-adaptador-de-retorno-vrsync).
O mesmo script aceita um retorno ou uma lista de até 100 em um arquivo JSON.

```bash
node scripts/enviar-integracao.mjs retorno-olx retornos.json
```

Use a origem HTTPS da imobiliária e a chave de retorno gerada no painel.
É possível reenviar o arquivo depois de uma interrupção. O receptor
ignora eventos repetidos e atrasados. A tradução de cada retorno real
depende do contrato e do acesso de homologação do portal.

## WhatsApp Cloud e CRM

No painel, informe o ID do telefone, a versão Graph, um modelo aprovado
sem variáveis e o idioma correspondente. Salve o segredo do app, o token
de acesso e o token de verificação. Configure no painel da Meta o webhook
`https://DOMINIO/integracoes/whatsapp/webhook` e assine o campo `messages`.

Um webhook assinado de mensagem de texto abre ou reutiliza um
contato no CRM. Se houver vários contatos ativos com o mesmo telefone,
o sistema abre uma conversa própria para evitar vincular ao contato errado.
No CRM, abra **Conversas do WhatsApp Cloud** para ver o histórico ou
confirmar o envio do modelo configurado. O destinatário vem de uma
conversa recebida ou do telefone cadastrado com `+`, código do país e DDD.
Registros de envio incerto ficam disponíveis para conferência. O sistema
evita reenviar automaticamente uma mensagem cuja entrega é desconhecida.

O backup precisa incluir as chaves do ASP.NET Core, usadas para proteger os
tokens. Consulte [Demonstração, backup e rollback](operacao-docker.md).
Para aceite no provedor, valide a assinatura e o desafio no domínio final,
envie um modelo aprovado para um destinatário de teste autorizado e
confira os estados de entrega e leitura no CRM.
