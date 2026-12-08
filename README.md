# Central de Atendimentos

Plataforma web de registro de atendimentos do suporte técnico, com interface inspirada no Movidesk
e espelhamento automático de cada ticket em um card do Trello (plano gratuito).

## O que ela faz

- **Tickets numerados** `AAAAMMDD` + `NNNN` sequencial do dia → `202610020001`, `202610020002`…
  (fuso America/Sao_Paulo; a sequência reinicia a cada dia; geração atômica, sem números repetidos).
- **Abertura** com cliente (nome fantasia), título, descrição completa, solicitante, canal, categoria,
  prioridade, status inicial, responsável e pessoas em acompanhamento.
- **Anexos**: clique, arraste ou **cole prints com Ctrl+V** direto no texto (até 10 MB por arquivo).
- **Linha do tempo** com registros de atendimento, notas internas e histórico automático de alterações.
- **Painel**, filtros por status/prioridade/responsável, busca e **exportação CSV** (abre no Excel).
- **Cadastro de clientes** e **equipe** (perfis Administrador e Agente).
- **Importação de clientes** por planilha (Excel/CSV, colunas reconhecidas automaticamente) ou pela
  **API de integração** (`POST /api/integracao/clientes` com token gerado em Configurações). Casa por CNPJ
  (ou nome fantasia) — reimportar não duplica.

### Setores (ex.: Suporte Técnico e Suporte Fiscal)

- Cada ticket pertence a um **setor** e cada agente a um setor. Administradores escolhem o setor no menu lateral
  (ou "Todos os setores") e veem e editam todos os tickets.

### O que o agente vê e edita

- O agente vê **somente os tickets que abriu ou de que é responsável**. Os tickets dos outros agentes não aparecem para ele.
- Ao abrir o ticket ele escolhe status, categoria, prioridade etc. **Depois de salvo**, ele só pode **editar a descrição**,
  **registrar o atendimento** (andamentos e notas internas) e **incluir anexos**. Status, responsável, título, ID sessão,
  categoria e prioridade passam a ser alterados apenas por administradores.
- Se um administrador trocar o responsável, quem abriu continua vendo o ticket e o novo responsável passa a ver também.
- Cada setor tem **seu quadro no Trello** (Configurações → Quadros) e **suas categorias**.
- Clientes, login e numeração `AAAAMMDDNNNN` são compartilhados (sem números repetidos entre setores).
- Administradores podem **transferir** um ticket de setor (o card muda de quadro junto).
- Novos setores podem ser criados em **Categorias e canais**.

### Gestão (administradores)

- **Painel com dashboards**: além dos indicadores do topo, o administrador vê os gráficos já na tela inicial.
  Eles abrem sempre em **Hoje** (gráfico por hora) e o período pode ser trocado para 7 dias, 30 dias ou este mês.
- **Relatórios da gestão** (7 abas), com filtros de período, setor, técnico, módulo do sistema, canal e
  atendimentos de revenda (**separados**, padrão, ou incluídos no suporte):
  - **Visão geral**: tickets (comparados ao período anterior), clientes, sessões LogMeIn, espera média, sessão ativa
    média, desistências e bugs.
  - **Clientes**: quem mais entra no suporte, recorrentes (5+ tickets), novos, módulo mais frequente, bugs e horas de sessão.
  - **Técnicos**: tickets, sessões, duração média da sessão, espera dos clientes e taxa de registro das sessões.
  - **Horários de pico**: mapa de calor dia da semana × hora pela **hora em que o cliente entrou na fila**, com
    **Total no período** ou **Média por dia**; sessões e espera média por hora; desistências por dia × hora.
  - **Bugs (Qualidade/DEV)**: tickets que passaram por Encaminhado p/ Qualidade ou p/ Desenvolvimento — reportados,
    resolvidos, em aberto (com dias na etapa), por módulo e por cliente.
  - **Tempo de atendimento**: **espera na fila** e **sessão ativa** medidas separadamente (a espera infla a média),
    média e mediana, faixas, duração por módulo e **desistências** (quantas, taxa e quanto esperaram antes de desistir).
    O tempo "abertura → conclusão" do ticket não é usado: o ticket é registrado depois do atendimento.
  - **Revendas**: ranking das revendas que **transferem trabalho** para o suporte (fizemos pela revenda × orientamos,
    vieram sem informação, horas de sessão, bugs e módulos); clique numa revenda para ver os atendimentos e gerar o PDF dela.
  - **Exportar CSV desta aba** e **Relatório em PDF (padrão ACS)** (impressão com logo e cabeçalho).
- **API de relatórios do Rescue** (Configurações → LogMeIn Rescue): o administrador informa e-mail e senha do Rescue
  uma vez (a senha **não é guardada**, só o código de acesso) e o ID do grupo de técnicos. A Central busca de hora em
  hora as sessões (espera, duração) e as **sessões perdidas** (desistências); na primeira vez, os últimos 60 dias.
  O Rescue libera um relatório por minuto, então o histórico leva alguns minutos. Sem a API, os relatórios usam os
  envios automáticos das sessões (sem desistências).
- **Alerta de sessões paradas** (Configurações → LogMeIn Rescue): se nenhuma sessão do LogMeIn chegar por **2 horas**
  no horário de atendimento (padrão: **segunda a sábado, 6h às 23h**, horário de Brasília), os administradores veem um
  aviso no topo da Central e recebem um e-mail (uma vez por ocorrência). Quando uma sessão volta a chegar, o aviso some e
  vai um e-mail de "normalizado". Com a API do Rescue conectada, o aviso diz quantas sessões o Rescue teve que não
  chegaram (sinal de URL de exportação apagada). Tempo, dias e horário são ajustáveis; o alerta pode ser desligado.
- **Personalizar** (no Painel): cada administrador escolhe quais dashboards aparecem, em que
  ordem, em que formato e com que largura (tela inteira ou meia tela; dois de meia tela seguidos ficam lado a lado);
  a escolha fica salva no usuário. "Restaurar padrão" volta ao conjunto original. No Painel, o padrão é
  "Abertos × concluídos" e "Em aberto — atualizados recentemente" lado a lado.
- **Formato de cada gráfico**, trocado direto no card: abertos × concluídos em colunas, linhas ou tabela;
  rankings (status, tempo parado, categoria, canal, clientes) em barras, colunas ou tabela; desempenho por técnico
  em tabela ou barras; técnico × status em tabela ou mapa de calor.

### Data de abertura × atualização

- A **data de abertura** (`created_at`) é gravada na criação e **nunca muda** — é ela que os relatórios, gráficos e o
  filtro de período usam. As listas e o Painel mostram **Aberto em** (fixo) e **Atualizado** (muda a cada registro,
  mudança de status ou edição).

### Atendimento de revenda e compartilhamento

- Na abertura do ticket, **☑ Atendimento de revenda**: a revenda (cadastrada como cliente) é o cliente do ticket; o campo
  **Cliente final atendido** é opcional. Com a caixa marcada aparecem duas perguntas **obrigatórias**:
  **"A revenda trouxe o problema e o que já tentou?"** (Sim / Parcialmente / Não) e **"Como foi resolvido?"**
  (Orientamos a revenda / Fizemos pela revenda) — base do ranking da aba Revendas. Administradores podem
  marcar/desmarcar depois nas propriedades (remarcar pede as respostas; desmarcar limpa).
- Aparece como etiqueta **Revenda** no ticket, nas listas (filtro **Somente revenda**), no card do Trello e no CSV
  (colunas "Atendimento de revenda", "Cliente final", "Revenda trouxe o problema e o que já tentou" e "Como foi resolvido").
- **🔗 Compartilhar** (em **todos** os tickets — "com o cliente" ou "com a revenda"; agentes e administradores): gera um
  link de consulta, **somente leitura e sem login**
  (`/p/<código>`), com dados do ticket, descrição, registros (**sem notas internas**), mudanças de status e anexos/vídeos.
  Vale **45 dias**, pode ser **renovado** (mesmo link) ou **cancelado**, e pode ser enviado por **e-mail** (Brevo).
  Tudo fica registrado no histórico do ticket.

### Vídeos e arquivos acima de 10 MB

O Trello grátis aceita até 10 MB por anexo. Para arquivos maiores, a plataforma pede o **link de compartilhamento do
OneDrive** (ou use o botão "🎬 Vídeo ou arquivo maior que 10 MB?"). O link entra como anexo do ticket e do card.

### Equipes de Qualidade e Desenvolvimento (e-mail)

Em **Equipe → Editar**, marque **Equipe de análise: Qualidade e/ou Desenvolvimento**. Quando um ticket é aberto ou movido
(pela plataforma, pelo Trello ou em lote) para **Encaminhado p/ Qualidade** ou **Encaminhado p/ Desenvolvimento**, as
pessoas marcadas naquela equipe entram no **acompanhamento** do ticket (e passam a vê-lo) e recebem um **e-mail** com os
dados do ticket, a descrição formatada, o último registro e o link. O envio usa o **Brevo** (grátis até 300 e-mails/dia):
configure a chave da API e o remetente em **Configurações → 4. E-mails** (ou pelas variáveis `BREVO_API_KEY`,
`MAIL_SENDER_EMAIL` e `MAIL_SENDER_NAME`). Envios e falhas ficam registrados no histórico do ticket.

### LogMeIn Rescue: sessões viram tickets pré-prontos

- No cadastro da **Equipe**, cada técnico recebe o **ID do técnico no LogMeIn Rescue**.
- Em **Configurações → 6. LogMeIn Rescue** fica o endereço (com código secreto) para colar no Admin Center do Rescue
  (grupo de técnicos → Configurações → Exportação de dados da sessão → enviar para URL **no início e no fim** da sessão).
- Cada sessão chega em **Sessões LogMeIn** (menu, com contador e aviso) do técnico, como **rascunho**: sem número, sem card
  no Trello e fora dos relatórios. **Abrir ticket** traz canal de acesso remoto, ID da sessão, cliente reconhecido (CNPJ ou
  nome informado no Rescue), responsável e o início da descrição; o técnico completa categoria, status e o problema.
  O botão **↗** abre em outra aba, para registrar vários atendimentos ao mesmo tempo. Sessões de teste podem ser descartadas.
- Quando a sessão termina, a duração e as anotações do técnico no Rescue entram no rascunho de quem encerrou ou, se o
  ticket já foi aberto, no histórico do ticket.
- **Conversa da sessão (chat):** quando a sessão termina, entra inteira no ticket como registro comum
  ("Registro da conversa do LogMeIn Rescue"), visível também no link do cliente, para prova em caso de contestação.
  Não vai para o Trello. Depende de **"Omitir texto da conversa da publicação em uma URL"** ficar desmarcado no Rescue.
- **Transferido por:** o Rescue não manda esse campo; a Central lê do registro da conversa a linha "Sessão de entrada a
  partir de: Fulano. Comentário: …" e preenche "Fulano: comentário", como na coluna do Console Técnico.
- **Ticket aberto manualmente** (Novo ticket) com o ID de uma sessão do próprio técnico: o rascunho dele daquela sessão
  sai da lista sozinho e fica ligado ao ticket (a conversa e a duração entram nele no fim). Rascunhos de outros técnicos
  da mesma sessão não mudam.
- **Descartou por engano?** O aviso "Sessão descartada" traz **Desfazer** (8 s), e as descartadas dos últimos 7 dias
  ficam em **"Descartadas recentemente"**, no fim da tela, com **Restaurar**.
- **Descarte automático:** sessões sem registro há **7 dias sem movimentação** (de todos os técnicos) são descartadas
  sozinhas (ao iniciar o servidor e a cada hora), marcadas como "descartada automaticamente" e ainda restauráveis.
- **Visão:** cada um vê só as próprias sessões; administradores têm "Ver de todos os técnicos", com filtros de
  **situação** (pendentes / descartadas automaticamente / todas as descartadas), **período** (início da sessão),
  **técnico** e **cliente** (nome, empresa ou CNPJ) e o total por técnico, para cobrar os registros.
- Sessão transferida ou devolvida à fila: **cada técnico que pegou a sessão tem o próprio rascunho** (o do novo técnico
  traz "Transferido por"); nada sai da lista de ninguém sozinho. Os dois podem abrir ticket com o mesmo ID de sessão
  (ex.: técnico registra a diferença de caixa e o fiscal, a nota de devolução) ou descartar.
- Sessão de técnico sem ID cadastrado na Equipe é **ignorada** (só fica registrada nos últimos envios recebidos): quem não
  registra tickets aqui não gera rascunhos.
- Configurações mostra os **últimos envios recebidos**, com os campos que o Rescue mandou (para conferência).

### ConectDesk: funciona junto com o LogMeIn
O ConectDesk (acesso remoto próprio da ACS) entra na mesma lista **Sessões remotas**, com a etiqueta da origem.
- **Como liga:** no Admin do ConectDesk, *Configurações → Integrações*, crie uma chave só para a Central com as permissões
  **Histórico de atendimentos** e **Conversas**. Cole em *Configurações → 7. ConectDesk*. A chave é testada, fica só no
  servidor e não volta para a tela.
- **Como chega:** o ConectDesk não avisa a Central (não há webhook). A Central consulta a API a cada 2 minutos, só o que
  mudou (`CONECTDESK_SYNC_MINUTES` muda o intervalo). Na primeira vez traz 60 dias de histórico, que vai **só para os relatórios**.
- **Rascunhos:** cada atendimento iniciado depois da conexão vira rascunho de cada técnico que passou por ele
  (transferências incluídas). O técnico é reconhecido **pelo nome**, porque a API ainda não manda ID nem e-mail: vale o
  campo *Nome no ConectDesk* da Equipe ou, se vazio, o nome do cadastro. Nome sem cadastro aparece como aviso em
  Configurações. Preencher o nome depois devolve o rascunho para a pessoa.
- **Ao terminar:** a duração e a conversa do atendimento entram no ticket (ou ficam no rascunho até ele ser aberto).
- **Relatórios:** espera, sessão ativa, desistências (encerrado sem técnico) e avaliação dos clientes. O filtro
  *Origem das sessões* separa LogMeIn e ConectDesk.
- Limite da API: 60 consultas por minuto por chave. A Central usa no máximo 40 por rodada.

### Identidade visual ACS

Telas, página do link do cliente e e-mails seguem o padrão dos relatórios da ACS: vermelho `#E30613`, preto/grafite,
fonte Poppins, logo (`public/logo-acs.png`), barra vermelha sob os títulos, tabelas com cabeçalho grafite e o slogan
"Seja ACSertivo!". As cores ficam em variáveis no topo de `public/styles.css`. O layout anterior (azul) está guardado em
`layout-antigo/`, com instruções no `LEIAME.md` da pasta.

### Animações

- Rodam só no navegador (nenhum custo para servidor, banco ou Trello) e só com movimento/transparência/recorte.
- **Troca de tema** (botão ☀/☾): Círculo, Cortina, Fade, Diagonal ACS ou Sem animação; duração padrão 600 ms.
- **Painel e Relatórios**: cartões em sequência, números contando, barras crescendo e linhas sendo desenhadas.
- **Ticket aberto**: botão "Abrindo…" → "✓ Ticket aberto" e o aviso **"Ticket aberto!"** com o número em destaque e os
  dados principais (cliente, CNPJ, assunto, status, prioridade, canal, ID da sessão, responsável, setor, abertura),
  com **Copiar dados**, **Ver ticket** e **OK** (volta para a tela de onde a pessoa veio).
- Novo registro no ticket entra com destaque; contadores do menu "pulam" quando aumentam; avisos e janelas animados;
  blocos de carregamento quando o servidor demora; entrada suave ao trocar de tela. Atualizações automáticas não animam.
- **Meu perfil → Aparência**: ligar/desligar animações (padrão: ligadas, mesmo com as animações do Windows desligadas),
  estilo da troca de tema e duração (250 a 1500 ms), com "Voltar ao padrão" e "Testar". Vale por navegador.

### Tema claro e escuro

O botão ☀/☾ na barra superior alterna entre tema claro e escuro, e em **Meu perfil → Aparência** há também a opção
**Automático**, que segue o tema do sistema (Windows, celular). A escolha fica guardada no navegador. A impressão sai
sempre em tema claro.

### Menu lateral retrátil

O botão ☰ no topo recolhe o menu para uma faixa só com ícones (o nome aparece ao passar o mouse) e o expande de
novo; a escolha fica lembrada no navegador. No celular o menu abre por cima da tela e fecha ao escolher uma opção.
- **Encerramento em lote**: escolhe os status (Em análise, Pendente e Aguardando visita técnica pré-marcados;
  Qualidade/Desenvolvimento desmarcados), dias sem movimentação e técnico; confere a lista, desmarca o que não
  deve fechar e encerra como Concluído ou Visita técnica concluída, com motivo registrado no histórico e no card.

### Categorias, subcategorias e canais editáveis

Em **Categorias e canais** (administradores): incluir, renomear e remover canais de atendimento,
categorias (por setor) e subcategorias (por categoria). Categorias e subcategorias aparecem sempre em **ordem
alfabética** (inclusive as novas); os canais têm ordem manual (↑↓). Os tickets guardam o nome escolhido, então mudanças
valem para novos tickets e não alteram o histórico.

### Onde ficam os anexos

Os anexos ficam **somente no Trello** (no card do ticket). O banco guarda apenas nome, tipo e tamanho, e a
plataforma busca o arquivo no Trello quando alguém abre. Se o Trello estiver indisponível no momento do envio,
o arquivo fica temporariamente no banco e é reenviado automaticamente na próxima sincronização (~2 min).

### Usuário do Trello é opcional

O técnico usa a plataforma sem conta no Trello; o card recebe a etiqueta **Técnico: nome**. Quem tiver o usuário
do Trello preenchido **e já fizer parte do quadro** entra como membro dos cards que acompanha. Ninguém é convidado
para o quadro automaticamente (o plano grátis do Trello aceita até 10 colaboradores por Workspace).

### Integração com o Trello

| Na plataforma | No Trello |
|---|---|
| Ticket aberto | Card criado na lista do status: **`[202610020001] Nome Fantasia — Título do problema`** |
| Descrição + dados do cliente | Descrição do card (com link de volta para a plataforma) |
| Anexos (imagens, PDFs, etc.) | Anexos do card |
| Cada registro / nota interna | Comentário no card |
| Mudança de status | Card movido para a lista correspondente |
| Prioridade | Etiqueta colorida (Baixa, Média, Alta, Urgente) |
| Técnico responsável | Etiqueta **`Técnico: <nome>`** (uma cor por técnico) — use o filtro do Trello para ver só os cards dele |
| Responsável e acompanhamento | Membros do card (apenas quem já faz parte do quadro) |
| **Card arrastado de lista no Trello** | Status do ticket atualizado aqui (a cada ~2 min ou em "Sincronizar agora") |

Listas criadas no quadro, na ordem do fluxo:

1. Atendimentos em análise
2. Atendimentos pendentes de análise da gestão
3. Aguardando visita técnica
4. Encaminhados para Qualidade
5. Encaminhados para Desenvolvimento
6. Atendimentos concluídos
7. Visita técnica concluída (presenciais, separados dos concluídos por acesso remoto)

Listas novas são criadas automaticamente nos quadros já configurados ao iniciar a aplicação. Renomear ou
reordenar listas no Trello não afeta a integração; arquivar/excluir uma delas, sim.

Se o Trello estiver fora do ar ou mal configurado, o ticket é salvo do mesmo jeito: o erro aparece no
ticket e o botão **Enviar ao Trello** recria o card com todo o histórico.

---

## Onde hospedar (gratuito)

| Peça | Serviço recomendado | Plano grátis |
|---|---|---|
| Banco de dados | **[Supabase](https://supabase.com)** (PostgreSQL) | 500 MB, sem prazo; pausa após 7 dias **sem nenhum acesso** |
| Aplicação | **[Render](https://render.com)** (Web Service) | Grátis; "dorme" após 15 min sem uso e leva ~30 s para acordar |

Alternativas de banco: [Neon](https://neon.tech) (PostgreSQL, 0,5 GB grátis). Alternativas de app:
[Railway](https://railway.app) (créditos de teste) ou [Koyeb](https://koyeb.com).

> Os anexos ficam só no Trello; o banco guarda apenas texto (~30–40 MB/mês com ~250 tickets/dia).
> No plano grátis (500 MB, sem backup) isso dura cerca de 1 ano; o Supabase Pro (8 GB, backup diário) é o recomendado para uso contínuo.

### Passo 1 — Banco no Supabase

1. Crie uma conta em supabase.com → **New project** (região *South America (São Paulo)*). Anote a senha do banco.
2. No projeto, clique em **Connect** → aba **Connection string** → escolha **Session pooler**.
3. Copie a URL (`postgresql://postgres.xxxx:[SUA-SENHA]@aws-0-sa-east-1.pooler.supabase.com:5432/postgres`)
   e troque `[SUA-SENHA]` pela senha do passo 1.

As tabelas são criadas sozinhas na primeira vez que a aplicação sobe.

### Passo 2 — Aplicação no Render

1. Suba esta pasta para um repositório no GitHub (pode ser privado).
2. No Render: **New → Blueprint** → selecione o repositório (o arquivo `render.yaml` já configura tudo).
3. Preencha as variáveis pedidas:
   - `DATABASE_URL` = URL do Supabase (passo 1)
   - `APP_URL` = endereço que o Render der ao serviço (ex.: `https://central-atendimentos.onrender.com`)
4. Ao terminar o deploy, abra o endereço: a primeira tela pede para **criar o administrador**.

### Passo 3 — Conectar o Trello e criar o quadro

Na plataforma, como administrador, vá em **Configurações / Trello**:

1. Abra [trello.com/power-ups/admin](https://trello.com/power-ups/admin) → **Novo** → crie a integração
   (nome: "Central de Atendimentos", escolha seu Workspace).
2. Em **Chave da API**, copie a **API Key**, cole na plataforma e salve.
3. Clique no link **Gerar token** que aparece, autorize, copie o token, cole e clique em **Salvar e testar**.
4. Clique em **Criar quadro com as listas**. Pronto: o quadro "Suporte Técnico — Atendimentos" é criado
   com as 6 listas e as etiquetas. (Se preferir usar um quadro já existente, cole o link dele no campo ao lado:
   as listas que faltarem são criadas.)

### Passo 4 — Equipe

Em **Equipe**, cadastre cada pessoa com o **usuário do Trello** (o nome após o `@` no perfil do Trello).
É ele que permite adicionar a pessoa como membro dos cards que ela acompanha.

> Plano grátis do Trello: até **10 colaboradores por Workspace** e 10 MB por anexo.

---

## Rodar no seu computador (teste)

Requer [Node.js 22.13+](https://nodejs.org).

```bash
npm install
npm start
```

Abra http://localhost:3000. Sem `DATABASE_URL`, os dados ficam em `data/suporte.db` (SQLite).
Para usar o Supabase localmente, copie `.env.example` para `.env` e preencha.

## Estrutura

```
server.js          rotas da API e servidor web
src/db.js          PostgreSQL (produção) ou SQLite (local), criação das tabelas
src/tickets.js     regras dos tickets, numeração e espelhamento no Trello
src/trello.js      cliente da API do Trello (quadro, listas, cards, membros, anexos)
src/clients.js     importação de clientes (planilha/API) e token de integração
src/catalog.js     setores, canais, categorias e subcategorias (cadastros editáveis)
src/reports.js     relatórios (widgets do Painel e relatórios da gestão em 7 abas)
src/logmein.js     sessões do LogMeIn Rescue recebidas por URL (viram tickets pré-prontos)
src/rescue.js      API de relatórios do Rescue (sessões, espera e desistências)
src/lmialert.js    alerta de sessões do LogMeIn paradas no horário de atendimento
src/auth.js        senhas (scrypt) e sessão por cookie assinado
src/constants.js   status ↔ listas do Trello, prioridades, categorias, canais
public/            interface (HTML/CSS/JS, sem framework)
```

Categorias e canais são editados pela própria plataforma. Para mudar os nomes das listas (etapas) do Trello,
edite `src/constants.js`.
