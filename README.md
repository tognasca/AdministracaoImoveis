# Imóveis Cotia

Primeira etapa do projeto. Uma aplicação ASP.NET Core 10 serve a vitrine e o painel administrativo. O PostgreSQL 17 armazena os cadastros e os metadados. Os arquivos de imagem ficam em uma pasta externa à instalação.

## Executar no Windows

Abra o Docker Desktop e extraia o ZIP. No PowerShell, dentro de ImoveisCotia:

```powershell
Copy-Item .env.example .env
New-Item -ItemType Directory -Force midia
notepad .env
```

Defina POSTGRES_PASSWORD com letras e números e ADMIN_PASSWORD com uma senha única de pelo menos 16 caracteres. Se preferir outro disco, crie a pasta e use, por exemplo, `MEDIA_DIRECTORY=D:/Imoveis/Midia`. O Docker Desktop deve ter acesso à pasta. No Linux, o usuário do container (UID 1654 da imagem .NET) precisa gravar no diretório montado.

```powershell
docker compose up -d --build
docker compose ps
Invoke-RestMethod http://localhost:5086/health
```

- Painel administrativo — http://localhost:5086/admin
- Vitrine — http://localhost:5086/#vitrine

O modo Development permite a autenticação por HTTP no endereço local. A porta está vinculada a 127.0.0.1. Para uma implantação externa, configure HTTPS com o proxy, use Production e mantenha a porta do PostgreSQL interna. Não compartilhe o .env.

## Verificar o primeiro fluxo

1. Entre no painel com o usuário admin e a senha do .env. O primeiro startup cria esse usuário. A variável é usada no bootstrap, então trocar o .env depois da criação não redefine sua senha.
2. Crie um imóvel com código, origem, título, tipo, cidade e preço. Salve como rascunho.
3. Envie até cinco fotos JPEG, PNG ou WebP de até 8 MB cada. Selecione a capa e, se desejar, cadastre o link do álbum.
4. Atualize o status para Publicado e confirme que o imóvel e suas fotos aparecem na vitrine.
5. Tente enviar uma sexta imagem, marque o imóvel como Vendido e confirme que o anúncio sai da vitrine.
6. Reinicie os containers com `docker compose restart` e confirme que o cadastro e as fotos permanecem.

## Estrutura

- `src/Imoveis.Web` contém API, autenticação, vitrine e painel.
- `src/Imoveis.Web/Database/` contém as migrações aplicadas pela aplicação no início, inclusive em um volume criado com a versão inicial.
- `compose.yaml` sobe banco e aplicação. O volume database contém o banco e o volume keys contém as chaves das sessões. As fotos ficam na pasta montada pelo usuário.
- O URL do imóvel usa um UUID imutável. Origem e código têm unicidade independente de maiúsculas e minúsculas.
- O limite da galeria é imposto no banco. O álbum externo é um link opcional que abre o endereço de origem.
- A aplicação começa com o banco vazio. Para carregar um catálogo fictício, use o roteiro de [demonstração e operação Docker](docs/operacao-docker.md).
- O [roteiro de operação Docker](docs/operacao-docker.md) inclui backup consistente do banco, da mídia e das chaves, além da restauração em um projeto separado.

## Importação e usuários

No painel, clique em **Importar arquivo** ou acesse http://localhost:5086/admin/importacoes. Após entrar, escolha XLSX, CSV, TXT, JSON ou XML. O JSON aceita uma lista de objetos ou a chave `properties` da exportação. O XML aceita a estrutura `imoveis/imovel` da exportação. Os arquivos entram na revisão de mapeamento. O feed VRSync pode usar extensão XML ou VRSYNC e importa anúncios de venda com preço em reais. A revisão informa quantos anúncios de outras modalidades foram ignorados. Selecione a origem, revise o mapeamento e confirme o lote. Clique em **Salvar mapeamento agora** para gravar a configuração, ou marque a opção de salvar antes de revisar. A lista **Mapeamentos salvos** consulta o banco ao abrir Importações. O painel exibe as últimas 30 falhas de confirmação de lote e extração de PDF da imobiliária, com data, operação e código HTTP. Ao confirmar um lote, o arquivo original fica no PostgreSQL e pode ser baixado no histórico. A primeira aba do XLSX é usada e a primeira linha contém os cabeçalhos. Arquivos delimitados devem ser UTF-8. Uma coluna vazia preserva o conteúdo do cadastro existente. Novos imóveis entram como rascunho. O sistema preserva a identidade, o álbum, as fotos e o estado de publicação dos imóveis atualizados.

Em **Importar imóveis → Exportar catálogo**, baixe até 5.000 imóveis da imobiliária atual em JSON, CSV, TXT delimitado, XML ou Excel. O Excel mantém códigos como texto e inclui os dados do catálogo. A exportação JSON devolve um `cursor` com `since` e `afterId`. Use os dois parâmetros para continuar uma página. Para consultas periódicas, releia uma janela sobreposta com `since` e aplique as alterações por ID e data, incluindo as mudanças de galeria. Use **Imprimir ou salvar PDF** para abrir a versão de impressão e selecione **Salvar como PDF** no navegador.

O administrador cadastra operadores na tela **Usuários**. Operadores gerenciam imóveis e importações. Apenas administradores gerenciam contas.

No painel, abra **Configurações → Imagem do banner principal** para enviar, substituir ou remover a foto da vitrine. A imagem fica na pasta de mídia, junto com as fotos dos imóveis, e faz parte do mesmo backup.

Defina VITRINE_WHATSAPP no .env para exibir o botão de contato nos anúncios.

## Teste de integração

Use um banco de homologação. O teste cria um imóvel de teste, registra uma importação e remove as fotos após verificar o fluxo. O cadastro de teste permanece retirado e o histórico permanece no banco.

```powershell
$env:IMOVEIS_ADMIN_PASSWORD = 'SENHA_DO_ADMIN'
node scripts/verificar-integracao.mjs
Remove-Item Env:IMOVEIS_ADMIN_PASSWORD
```

Consulte a [matriz de aceite](docs/saas-release-checklist.md) para acompanhar a homologação. Em **Configurações → Canais de publicação**, configure o feed OLX/VRSync, o retorno pelo adaptador e a chave do catálogo externo.

### Menu público

Em **Menu da vitrine**, crie categorias, altere nomes, posições e visibilidade. Selecione a categoria no cadastro do imóvel. As categorias e a galeria exibem apenas anúncios publicados. A galeria reúne anúncios com fotos. O item Contato aparece quando o WhatsApp da vitrine está configurado.

### Tratar PDF

No painel, abra **Tratar PDF** para extrair texto selecionável de um arquivo de até 8 MB e 100 páginas. A tela sugere imóveis a partir de colunas reconhecidas e de trechos com referências, títulos e preços. Revise a grade, consulte a página de origem e use **Usar na grade** para recuperar um trecho separado como informativo. A prévia compara o código e a origem com os cadastros existentes. O PDF original fica no histórico após a confirmação. Nas páginas sem texto selecionável, o servidor tenta Tesseract em português e inglês e, se necessário, GOCR. Até 20 páginas digitalizadas são processadas, duas por vez. A grade preserva a numeração original, identifica a origem da leitura e sinaliza páginas pendentes. Em **Lotes de PDF**, o arquivo e o resultado ficam disponíveis durante 24 horas, inclusive após sair da página ou reiniciar o serviço. Cada imobiliária pode manter até 20 lotes nesse período. Na conferência do lote, clique em **Analisar fotos e sugerir imóveis**. A análise local usa a página do PDF e a posição de códigos ou títulos identificados. Abra a página de origem, aceite uma sugestão ou escolha o imóvel manualmente. As fotos ficam de fora até você escolher o destino e confirmar o lote. Em páginas digitalizadas sem texto posicionado, o modo manual está disponível quando houver vários imóveis. Em **Imóveis → Fotos → Adicionar fotos de um PDF**, confira as imagens incorporadas pela página de origem e selecione as que pertencem ao imóvel aberto.

O campo **Modelo de leitura** permite identificar automaticamente o Tabelão Kallas e Kazzas ou usar o leitor genérico. Nesse tabelão, cada opção de metragem e preço gera uma linha candidata. Entrega, endereço e vagas ficam nas observações internas. Preços no formato 240,000.00 são convertidos para o valor numérico correspondente. Intervalos de área e cidades exigem revisão. Códigos ausentes são gerados automaticamente e podem ser editados. O reconhecimento é uma sugestão, pois o formato dos PDFs pode mudar.

No leitor genérico, cabeçalhos de tabela orientam os campos mesmo sem código ou com colunas reordenadas. Colunas vazias são preservadas no texto alinhado; nomes como Valor, Metragem e Dorms são reconhecidos. Colunas adicionais ficam nas observações internas. Confirme a grade: PDFs com células mescladas ou texto quebrado podem exigir correção manual. Execute `node scripts/verificar-pdf-cabecalhos.mjs` para validar os casos do leitor.

Na grade de tratamento do PDF, a coluna **Revisão** mostra erros de importação e dados que faltam para publicar (cidade, tipo e preço). Áreas em intervalo ficam sinalizadas para conferência. Os campos são destacados e a contagem é atualizada durante a edição. Pendências de publicação permitem salvar como rascunho; erros de importação precisam ser corrigidos na conferência. O botão de excluir usa um ícone compacto. A grade tem altura limitada, cabeçalhos fixos e uma barra horizontal adicional no topo.

Quando não há código no PDF, a revisão gera um código `PDF-…` antes da conferência. O código original é preservado. A sugestão usa os dados de identificação da opção, sem o preço; opções idênticas na mesma revisão recebem sufixos. Alterações nesses dados ou na ordem de opções idênticas podem mudar a sugestão em uma nova extração: confira a prévia ao reimportar.

No tratamento de PDF, a cidade ausente recebe **São Paulo** como padrão editável. Cidades explícitas ou identificadas em uma localização como `Centro - Cotia/SP` são preservadas. A regra também vale ao adicionar linhas ou usar trechos na grade.

O campo **Zona** possui lista com Centro, Zona Norte, Zona Sul, Zona Leste e Zona Oeste, além de Não informada. Está disponível no cadastro e na grade do PDF, é salvo no imóvel e aparece nas características do anúncio. Importações reconhecem a coluna Zona/Região; no tabelão Kallas e Kazzas, os títulos de zona são aplicados às opções da seção. A zona pode ser corrigida na grade antes da importação.

Em **Tratar PDF → Exportar para Excel**, baixe a revisão em `.xlsx` com as abas Imóveis, Informações e Instruções. A aba Imóveis contém todos os candidatos e sua seleção; permite corrigir campos, excluir/reordenar linhas e usar as listas de Zona e Incluir. Cabeçalhos e códigos devem ser mantidos. A referência à página e ao texto original acompanha cada linha. **Carregar Excel corrigido** substitui a grade pela planilha, recalcula pendências e mantém a conferência obrigatória antes de gravar. Também é possível retomar uma revisão diretamente pelo Excel na tela inicial de Tratar PDF. Na mesma sessão, o histórico mantém o PDF original; ao retomar apenas pelo Excel, guarda a planilha corrigida. O limite é de 1.000 imóveis e 8 MB para o arquivo carregado. Os trechos da aba Informações são apenas para consulta. Teste o intercâmbio com `node scripts/verificar-pdf-excel.mjs`.

## API autenticada de catálogo

O catálogo v1 atende ao domínio verificado da imobiliária. Abra `/docs/catalogo` nesse domínio para consultar o Swagger e testar as rotas.

Com a sessão de administrador do painel, use `POST /api/admin/integracoes/catalogo/chave` com o cabeçalho `X-Imoveis-Action: 1`. A resposta contém o token em texto e o banco guarda somente o hash. Repetir o POST substitui a chave imediatamente. Use `DELETE` na mesma rota para revogá-la.

O backend da hospedagem do cliente envia `Authorization: Bearer <token>` por HTTPS ao domínio da imobiliária. Guarde a chave nas variáveis de ambiente do backend. Para hospedagem exclusivamente estática, use o pacote existente da vitrine e o catálogo público.

- `GET /api/v1/catalogo/imoveis` retorna até 30 imóveis publicados por página. Parâmetros disponíveis: `page`, `q`, `kind`, `maxPrice` e `bedrooms`.
- `GET /api/v1/catalogo/imoveis/{id}` retorna o anúncio publicado. Campo `photos` contém as rotas de fotos que o mesmo backend pode consultar com a chave.
- A chave tem permissão de leitura. A cota compartilhada entre as instâncias é de 120 solicitações por minuto, por imobiliária. A API retorna `429` e `Retry-After` quando a cota acaba.

## Integrações de catálogo e atendimento

Em **Configurações → Canais de publicação**, configure a origem de sincronização, as chaves dos conectores, a Conta WhatsApp Cloud e o retorno VRSync. O [guia de operação dos canais](docs/integracoes-canais.md) descreve os contratos e a demonstração sem credenciais externas.
