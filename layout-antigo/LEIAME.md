# Layout antigo (azul) da Central de Atendimentos

Cópia dos arquivos de tela como estavam em produção até 02/11/2026, antes da repaginação no padrão visual da ACS.
Esta pasta **não é usada pelo sistema** (o servidor só lê `public/` e `src/` da raiz); fica guardada para uso posterior.

| Arquivo | O que é |
|---|---|
| `public/styles.css` | cores, fontes e aparência de todas as telas |
| `public/app.js` | telas (menu, login, painel, tickets, relatórios…) |
| `public/index.html` | página base (ícone da aba, título) |
| `src/shares.js` | página do link de consulta do cliente/revenda e e-mail do link |
| `src/tickets.js` | inclui o modelo do e-mail para Qualidade/Desenvolvimento |

## Como voltar para o layout antigo

Copie os 5 arquivos desta pasta por cima dos arquivos de mesmo nome na raiz do projeto (`public/` e `src/`)
e faça o commit — o Render publica sozinho.

Atenção: `app.js`, `shares.js` e `tickets.js` também têm regras do sistema. Se houver mudanças de funcionamento
feitas depois de 02/11/2026, restaure só o `styles.css` e o `index.html` (aparência) ou peça para combinar as versões.
