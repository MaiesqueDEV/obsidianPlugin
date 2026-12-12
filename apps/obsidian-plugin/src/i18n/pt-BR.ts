export const ptBR = {
  pluginName: 'ObsidianSINC',
  status: {
    synced: 'Sincronizado',
    syncing: 'Sincronizando...',
    offline: 'Offline',
    error: 'Erro de sincronização',
    conflict_pending: 'Conflito pendente',
  },
  connection: {
    wsOnline: 'Conectado em tempo real (WSS)',
    wsOffline: 'Desconectado do canal em tempo real',
    authenticated: 'Autenticado',
    unauthenticated: 'Não conectado',
  },
  settings: {
    title: 'Configurações do ObsidianSINC',
    sectionAccount: 'Servidor e Conta',
    sectionVault: 'Cofre e Dispositivo',
    sectionSync: 'Sincronização e Segurança',
    serverUrlName: 'URL do servidor',
    serverUrlDesc: 'Endereço HTTPS do seu servidor ObsidianSINC (ex: https://sync.seudominio.com).',
    connectionStatusName: 'Status da conexão e conta',
    deviceNameName: 'Nome deste dispositivo',
    deviceNameDesc: 'Identificação visível na lista de dispositivos conectados e em cópias de conflito.',
    linkedVaultName: 'Cofre vinculado',
    autoSyncName: 'Sincronização automática',
    autoSyncDesc: 'Sincroniza alterações automaticamente enquanto o Obsidian estiver aberto.',
    reconcileIntervalName: 'Intervalo de reconciliação (segundos)',
    reconcileIntervalDesc: 'Frequência da verificação completa para detectar mudanças externas ou offline.',
    maxFileSizeName: 'Tamanho máximo por arquivo (MB)',
    maxFileSizeDesc: 'Limite local para envio de anexos, imagens e PDFs (padrão: 50 MB).',
    conflictStrategyName: 'Resolução de conflitos',
    conflictStrategyDesc: 'Define como preservar alterações simultâneas sem perda de conteúdo.',
    conflictSafeAutoCopy: 'Criar cópia de conflito automaticamente (Seguro)',
    conflictManual: 'Aguardar resolução manual',
    retentionDaysName: 'Retenção de exclusões (dias)',
    retentionDaysDesc: 'Prazo padrão em que arquivos excluídos permanecem recuperáveis na lixeira remota.',
    keepKeyInMemoryName: 'Solicitar senha de criptografia ao abrir',
    keepKeyInMemoryDesc: 'Mantém a chave do cofre apenas em memória RAM, exigindo desbloqueio a cada abertura.',
  },
  commands: {
    openSyncPanel: 'Abrir painel de sincronização',
    syncNow: 'Sincronizar agora',
    manageVaults: 'Gerenciar cofres sincronizados',
    manageDevices: 'Gerenciar dispositivos conectados',
    openConflicts: 'Ver conflitos pendentes',
    openTrash: 'Recuperar arquivos excluídos (Lixeira)',
  },
  notices: {
    syncNotConfigured: 'Configure a URL do servidor e conecte sua conta nas configurações do ObsidianSINC.',
    vaultLocked: 'Desbloqueie o cofre com sua senha de criptografia para sincronizar.',
    syncCompleted: 'Sincronização concluída com sucesso.',
    deviceRevoked: 'Este dispositivo foi revogado remotamente. As chaves locais foram limpas por segurança.',
  },
} as const;

export type TranslationDictionary = typeof ptBR;
export type SupportedLocale = 'pt-BR';

const dictionaries: Record<SupportedLocale, TranslationDictionary> = {
  'pt-BR': ptBR,
};

export function getTranslations(locale: SupportedLocale = 'pt-BR'): TranslationDictionary {
  return dictionaries[locale] ?? ptBR;
}
