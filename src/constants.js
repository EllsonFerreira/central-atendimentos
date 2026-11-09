// Status do atendimento ↔ listas do quadro Trello (na ordem do fluxo).
const STATUSES = [
  { key: 'em_analise', label: 'Em análise', trello: 'Atendimentos em análise', color: '#2563eb' },
  { key: 'pendente', label: 'Pendente (análise da gestão)', trello: 'Atendimentos pendentes de análise da gestão', color: '#d97706' },
  { key: 'aguardando_externo', label: 'Aguardando visita técnica', trello: 'Aguardando visita técnica', color: '#7c3aed' },
  { key: 'qualidade', label: 'Encaminhado p/ Qualidade', trello: 'Encaminhados para Qualidade', color: '#0891b2' },
  { key: 'desenvolvimento', label: 'Encaminhado p/ Desenvolvimento', trello: 'Encaminhados para Desenvolvimento', color: '#db2777' },
  { key: 'concluido', label: 'Concluído', trello: 'Atendimentos concluídos', color: '#16a34a', closed: true },
  // Concluído presencialmente (separado dos concluídos por acesso remoto).
  { key: 'externo_concluido', label: 'Visita técnica concluída', trello: 'Visita técnica concluída', color: '#0f766e', closed: true },
];

// Nomes antigos das listas no Trello: ao iniciar, listas que ainda têm esses nomes são renomeadas
// para o nome atual (listas renomeadas à mão no Trello não são tocadas).
const LEGACY_TRELLO_NAMES = {
  aguardando_externo: ['Aguardando abertura de atendimento externo'],
  externo_concluido: ['Atendimentos externos concluídos'],
};

// Status que encerram o ticket (gravam a data de conclusão e não contam como "em aberto").
const isClosed = (k) => !!(STATUSES.find((s) => s.key === k) || {}).closed;
const CLOSED_SQL = STATUSES.filter((s) => s.closed).map((s) => `'${s.key}'`).join(', ');

// ID da sessão (LogMeIn) por canal: obrigatório no acesso remoto ("Logmein", "Acesso remoto"…),
// opcional em "Visita técnica" e inexistente nos demais.
const channelKey = (name) => String(name || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const isRemoteChannel = (name) => /remot|logmein/.test(channelKey(name));
const sessionRule = (name) => (isRemoteChannel(name) ? 'required' : /visita/.test(channelKey(name)) ? 'optional' : null);

// Prioridades ↔ etiquetas do Trello.
const PRIORITIES = [
  { key: 'baixa', label: 'Baixa', trelloColor: 'green', color: '#16a34a' },
  { key: 'media', label: 'Média', trelloColor: 'yellow', color: '#ca8a04' },
  { key: 'alta', label: 'Alta', trelloColor: 'orange', color: '#ea580c' },
  { key: 'urgente', label: 'Urgente', trelloColor: 'red', color: '#dc2626' },
];

// Cores das etiquetas "Técnico: <nome>" (sem repetir as cores das prioridades).
const TECH_LABEL_COLORS = ['blue', 'purple', 'sky', 'pink', 'lime', 'black', 'blue_dark', 'purple_dark', 'sky_dark', 'pink_dark', 'lime_dark', 'black_light'];


const statusByKey = (k) => STATUSES.find((s) => s.key === k);
const priorityByKey = (k) => PRIORITIES.find((p) => p.key === k);

// Listas antigas: canais e categorias agora são cadastros editáveis (src/catalog.js).
// Mantidas só por compatibilidade durante a atualização.
const CATEGORIES = [];
const CHANNELS = [];

// Atendimento de revenda: duas perguntas obrigatórias (só quando "Atendimento de revenda" está marcado),
// para identificar as revendas que trazem para o suporte um trabalho que seria delas.
const REVENDA_INFO = [
  { key: 'sim', label: 'Sim' },
  { key: 'parcial', label: 'Parcialmente' },
  { key: 'nao', label: 'Não' },
];
const REVENDA_RESOLUCAO = [
  { key: 'orientamos', label: 'Orientamos a revenda' },
  { key: 'fizemos', label: 'Fizemos pela revenda' },
];

module.exports = { REVENDA_INFO, REVENDA_RESOLUCAO, STATUSES, PRIORITIES, TECH_LABEL_COLORS, CATEGORIES, CHANNELS, statusByKey, priorityByKey, isClosed, CLOSED_SQL, LEGACY_TRELLO_NAMES, isRemoteChannel, sessionRule };
