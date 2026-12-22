# Central de Atendimentos

**Sistema web para gerenciamento de chamados de suporte técnico, acompanhamento de atendimentos e análise de indicadores operacionais.**

O Central de Atendimentos é uma aplicação desenvolvida para organizar o fluxo de suporte técnico, centralizar informações dos chamados, acompanhar atividades da equipe e fornecer indicadores para auxiliar na gestão.

O projeto contempla funcionalidades de abertura e acompanhamento de tickets, gerenciamento de usuários, dashboards, relatórios e integração com ferramentas externas.

## Funcionalidades

### Gestão de chamados
- Abertura de tickets com numeração automática e sequencial.
- Cadastro de clientes, solicitantes e responsáveis.
- Classificação por categoria, subcategoria, canal e prioridade.
- Controle de status e acompanhamento dos atendimentos.
- Inclusão de anexos, imagens e vídeos.
- Histórico de alterações, registros e notas internas.
- Compartilhamento de tickets por links de consulta.

### Gestão de usuários e equipes
- Cadastro de usuários e controle de permissões.
- Perfis de administrador e agente.
- Organização de equipes por setores.
- Atribuição e transferência de responsabilidades.
- Controle de acesso aos chamados conforme o perfil do usuário.

### Dashboards e relatórios
- Indicadores de desempenho operacional.
- Gráficos de atendimentos e produtividade.
- Análise de volume de chamados por período.
- Acompanhamento de desempenho por técnico.
- Identificação de horários de maior demanda.
- Indicadores de tempo de espera e atendimento.
- Relatórios gerenciais com filtros personalizados.
- Exportação de informações em CSV e PDF.

### Integrações e automações
- Integração com Trello para sincronização de chamados.
- Atualização automática de status entre as plataformas.
- Sincronização de comentários, registros e anexos.
- Importação de clientes por planilhas e API.
- Integração com serviços externos de envio de e-mails.
- Automatização de processos de acompanhamento e atualização dos tickets.

### Interface e experiência do usuário
- Interface responsiva.
- Tema claro e escuro.
- Dashboards personalizáveis.
- Menu lateral retrátil.
- Animações e transições de interface.
- Filtros e mecanismos de pesquisa.

## Tecnologias utilizadas

| Tecnologia | Aplicação |
|---|---|
| JavaScript | Desenvolvimento da aplicação e regras de negócio |
| Node.js | Ambiente de execução |
| Express.js | Servidor e rotas da API |
| PostgreSQL | Banco de dados de produção |
| SQLite | Banco de dados para execução local |
| HTML5 | Estrutura das interfaces |
| CSS3 | Estilização e responsividade |
| APIs REST | Integração entre sistemas |
| Trello API | Sincronização de chamados |

## Arquitetura do projeto

A aplicação utiliza uma estrutura baseada em Node.js e Express.js, com separação de responsabilidades entre servidor, regras de negócio, persistência de dados e interface.

Principais diretórios:

- `src/` — módulos de banco de dados, autenticação, chamados, clientes, relatórios e integrações.
- `public/` — arquivos da interface, incluindo HTML, CSS e JavaScript.
- `server.js` — inicialização do servidor e configuração das rotas.
- `package.json` — dependências e scripts da aplicação.

## Como executar localmente

### Requisitos
- Node.js 22.13 ou superior.
- NPM.

### Instalação

Clone o repositório:

```bash
git clone https://github.com/EllsonFerreira/central-atendimentos.git
```

Acesse a pasta:

```bash
cd central-atendimentos
```

Instale as dependências:

```bash
npm install
```

Inicie a aplicação:

```bash
npm start
```

Acesse no navegador:

```text
http://localhost:3000
```

Para utilizar PostgreSQL, configure as variáveis de ambiente conforme o arquivo `.env.example`.

## Hospedagem

O projeto possui configuração para implantação utilizando serviços de hospedagem e banco de dados em nuvem.

A configuração de produção utiliza PostgreSQL e permite integração com serviços externos, mediante configuração das respectivas credenciais e variáveis de ambiente.

## Desenvolvimento do projeto

Este projeto foi desenvolvido com apoio de ferramentas de inteligência artificial, utilizadas como suporte durante a implementação e evolução das funcionalidades.

O desenvolvimento envolveu a definição de requisitos, estruturação de funcionalidades, validação de comportamentos e evolução de uma solução voltada à organização e gestão de processos de suporte técnico.

## Objetivo

Demonstrar a aplicação de tecnologias web na construção de uma solução de gestão de atendimentos, explorando conceitos de desenvolvimento backend e frontend, APIs REST, banco de dados, automação de processos, integração entre sistemas e análise de dados operacionais.

---

**Desenvolvido por Ellson Ferreira**

[GitHub](https://github.com/EllsonFerreira)
