# Homologação multiempresa

O Compose mantém o modo de instalação única por padrão. Com
`SAAS_ENABLE_MULTI_TENANT=true`, cada hostname precisa constar em
`saas_domains`, com `verified_at` preenchido e vinculado a uma imobiliária
ativa. Isso inclui o hostname da imobiliária original. Hosts desconhecidos,
não verificados e suspensos recebem HTTP 421.

O proxy deve preservar o host aceito e encaminhar somente domínios da
instalação. O bootstrap por `Admin__Password` cria somente o administrador
da instalação original.

## Cadastro de uma imobiliária

Configure `SAAS_PLATFORM_ADMIN_KEY` com uma chave aleatória de pelo menos
32 caracteres. Faça as chamadas abaixo no hostname da instalação original
com a sessão do administrador, o cabeçalho `X-Saas-Platform-Key` e
`X-Imoveis-Action: 1` nas operações de escrita.

1. Envie `POST /api/platform/imobiliarias` com `slug`, `name`, `username` e
   `password`. O retorno inclui o identificador da imobiliária.
2. Envie `POST /api/platform/imobiliarias/{id}/dominios` com `hostname`.
   Solicite ao cliente a publicação do TXT retornado em `dnsRecord`.
3. Consulte o DNS público e confira se o TXT publicado corresponde ao desafio.
   Em seguida envie o valor observado como `dnsValue` no
   `POST /api/platform/imobiliarias/{id}/dominios/{hostname}/verificacao`.
   A API registra a confirmação feita pelo operador e consome o desafio.
4. Configure a rota no proxy e o HTTPS para o novo hostname. Entre no painel
   pelo hostname do cliente com o administrador inicial.

Use `PUT /api/platform/imobiliarias/{id}/estado` com `status` igual a
`suspended` ou `active` para bloquear ou restabelecer o acesso por domínio.

## Dados preservados

- As migrações 018–020 atribuem os registros existentes de importação e vitrine
  à imobiliária original, ajustam as chaves por empresa e mantêm as restrições
  de propriedade e os vínculos por tenant.
- Fotos, logotipo e banner da instalação original mantêm os caminhos em disco.
  Novas imobiliárias usam diretórios próprios sob `Media:Path`.
- A migração 021 registra novas etapas do CRM e o usuário que fez cada mudança.
  Leads anteriores mantêm os dados existentes e ganham histórico quando a
  etapa muda.

## Validação de liberação

- O workflow executa build .NET 10, testes de parsers, inicialização com as
  migrações em PostgreSQL 17 sobre o esquema anterior, preservação de registros
  legados, regressão da instalação original e testes HTTP
  de acesso cruzado entre dois domínios em banco descartável.
- Antes de liberar clientes, validar a atualização e a restauração com uma
  cópia representativa do banco e da mídia da instalação, o proxy HTTPS e o
  fluxo de sessão em navegador.
- Ainda precisam de homologação visual os fluxos no desktop, smartphone e
  tablet, a revisão de fotos extraídas de PDFs por imóvel e os fluxos de
  operação do CRM e de domínios.

## Vitrine na hospedagem do cliente

Configure `SAAS_PUBLIC_CATALOG_BASE_URL` com a origem HTTPS da aplicação que
atende o catálogo público, por exemplo `https://imoveis.suaempresa.com.br`.
Com o modo multiempresa ativo, verifique também esse hostname na instalação.
O domínio do site estático do cliente continua apontando para a hospedagem dele.

No painel da imobiliária, abra **Configurações da vitrine** e escolha
**Baixar arquivos da vitrine**. Extraia todos os arquivos na raiz ou em uma
pasta, por exemplo `/imoveis/`, e mantenha-os juntos. O servidor do cliente
só precisa servir HTML, CSS e JavaScript. O ZIP já inclui em
`catalog-config.js` o endereço público da imobiliária. As alterações de
imóveis e identidade visual feitas no painel são exibidas nas próximas
consultas à API, sem baixar outro ZIP.

Quem já tem um layout próprio pode usar os GETs de
`/api/catalogo/{slug}/imoveis`, `/imoveis/tipos`,
`/imoveis/{id}`, `/vitrine/configuracao` e `/vitrine/tema` sob o mesmo
prefixo do catálogo. As fotos de imóveis usam
`/api/catalogo/{slug}/media/{imovelId}/{fotoId}`. Os caminhos de logotipo e
banner retornados pela configuração são relativos à origem da API. Essas
rotas ficam disponíveis para leitura pública sem credenciais. Cadastros,
CRM e configurações continuam no painel autenticado da plataforma.

## Matriz de aceite de 08/12/2026

| Entrega | Evidência | Pendência |
| --- | --- | --- |
| OCR e recuperação por página | PDFs mistos preservam texto digital e a numeração. Até duas páginas digitalizadas são processadas em paralelo. A API informa as páginas pendentes e a origem da leitura. O PostgreSQL conserva o lote, o arquivo original e o resultado. Uma leitura interrompida volta à fila após expirar a reserva. | Homologação de OCR com os PDFs do cliente. |
| Fotografias e conferência visual | Playwright distingue dois imóveis na mesma página por posição, mostra a evidência e grava apenas a foto confirmada. PostgreSQL desfaz cadastro e mídia preparada quando a galeria de destino está cheia. | Aceite com PDFs reais, incluindo páginas digitalizadas com vários imóveis, que podem exigir seleção manual. |
| Retorno de publicação | PostgreSQL e HTTP verificam recebimento, idempotência, ordenação, revogação e isolamento por domínio com um adaptador simulado. Configurações apresenta o último resultado por anúncio. | Ativação no Canal Pro depende do contrato de retorno e do acesso de homologação. Imovelweb e outros portais exigem a especificação e o acesso de testes de cada provedor. |
| Integrações em Configurações | Playwright verifica navegação para Canais de publicação, emissão e revogação de chave. VRSync, catálogo externo, fonte JSON, fonte simulada e WhatsApp Cloud ficam em Configurações. | Validação dos conectores no ambiente dos provedores. |
| Importação, exportação e sincronização | Parsers PDF/XLSX e formatos estruturados. PostgreSQL valida deduplicação por origem e código, exportação e alterações de galeria via cursor JSON. A interface exporta XLSX e PDF. O processador agenda revisões externas recebidas, cria rascunhos, preserva conflitos e ignora reenvios idênticos. Uma falha no meio do lote foi revertida e a revisão foi reaplicada após reinício. | Provar a origem e tradução dos lotes com os fornecedores aprovados. |
| CRM, WhatsApp e API externa | Playwright valida fila, histórico, link de WhatsApp e vitrine estática em outra origem. PostgreSQL valida captação, visita e isolamento. Com Graph simulado, o teste valida assinatura do webhook, recebimento, envio de modelo, confirmação de entrega e deduplicação. | Ativação no número da Meta e modelo aprovado em conta de homologação. |
| Luxury e responsividade | Playwright verifica CRM em 1366, 768 e 390 px, prévia da vitrine e tema escuro. | Aceite visual com o cliente em dispositivos reais. |
| Segurança e isolamento | PostgreSQL 17 com migração de registros legados e dois domínios. Isolamento de sessão, imóveis, mídia, CRM, importação, exportação e chaves. Proxy de teste valida TLS, cookies seguros e rejeição de domínios desconhecidos em modo Production. | Teste com o certificado, proxy e domínios reais do cliente. |
| Demonstração, backup e rollback | Demonstração com venda, locação e CRM. Restauração de banco e mídia em destino novo, com hashes, login, foto pública e lead verificados. | Restauração com dados representativos do cliente. A compilação e o rollback em um segundo projeto Compose passaram no GitHub Actions. |

A meta de 10/12/2026 é concluir o aceite operacional da instalação do
cliente. Em 11/12/2026 ficam a apresentação e a janela de contingência.
As dependências da tabela exigem validação com cada provedor antes da
ativação.

## Contrato do adaptador de retorno VRSync

Em **Configurações → Canais de publicação**, salve o feed e gere a chave
de retorno. Armazene o segredo no adaptador. Envie `POST` para
`https://DOMINIO-DA-IMOBILIARIA/integracoes/olx/retorno` com
`Authorization: Bearer CHAVE_DE_RETORNO` e `Content-Type: application/json`.

```json
{
  "propertyId": "00000000-0000-4000-8000-000000000001",
  "processedAt": "2026-12-08T15:00:00Z",
  "status": "published",
  "detail": "Anúncio aprovado"
}
```

Use o `ListingID` do feed e o horário do processamento informado pelo
portal. O adaptador traduz o resultado para `published`, `rejected` ou
`removed`. O detalhe é opcional e tem até 500 caracteres. Respostas 204
incluem reenvios e eventos fora de ordem. O administrador pode trocar ou
revogar a chave.

O [roteiro de operação dos canais](integracoes-canais.md) documenta os lotes agendados, o adaptador de retorno VRSync e o webhook do WhatsApp Cloud.
