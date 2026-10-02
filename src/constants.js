// Status do atendimento ↔ listas do quadro Trello (na ordem do fluxo).
const STATUSES = [
  { key: 'em_analise', label: 'Em análise', trello: 'Atendimentos em análise', color: '#2563eb' },
  { key: 'pendente', label: 'Pendente (análise da gestão)', trello: 'Atendimentos pendentes de análise da gestão', color: '#d97706' },
  { key: 'aguardando_externo', label: 'Aguardando atend. externo', trello: 'Aguardando abertura de atendimento externo', color: '#7c3aed' },
  { key: 'qualidade', label: 'Encaminhado p/ Qualidade', trello: 'Encaminhados para Qualidade', color: '#0891b2' },
  { key: 'desenvolvimento', label: 'Encaminhado p/ Desenvolvimento', trello: 'Encaminhados para Desenvolvimento', color: '#db2777' },
  { key: 'concluido', label: 'Concluído', trello: 'Atendimentos concluídos', color: '#16a34a' },
];

// Prioridades ↔ etiquetas do Trello.
const PRIORITIES = [
  { key: 'baixa', label: 'Baixa', trelloColor: 'green', color: '#16a34a' },
  { key: 'media', label: 'Média', trelloColor: 'yellow', color: '#ca8a04' },
  { key: 'alta', label: 'Alta', trelloColor: 'orange', color: '#ea580c' },
  { key: 'urgente', label: 'Urgente', trelloColor: 'red', color: '#dc2626' },
];

// Cores das etiquetas "Técnico: <nome>" (sem repetir as cores das prioridades).
const TECH_LABEL_COLORS = ['blue', 'purple', 'sky', 'pink', 'lime', 'black', 'blue_dark', 'purple_dark', 'sky_dark', 'pink_dark', 'lime_dark', 'black_light'];

const CATEGORIES = ['Dúvida', 'Erro / Falha', 'Instalação / Configuração', 'Solicitação', 'Melhoria', 'Treinamento', 'Outros'];
const CHANNELS = ['Telefone', 'WhatsApp', 'E-mail', 'Chat', 'Acesso remoto', 'Presencial'];

const statusByKey = (k) => STATUSES.find((s) => s.key === k);
const priorityByKey = (k) => PRIORITIES.find((p) => p.key === k);

module.exports = { STATUSES, PRIORITIES, TECH_LABEL_COLORS, CATEGORIES, CHANNELS, statusByKey, priorityByKey };
