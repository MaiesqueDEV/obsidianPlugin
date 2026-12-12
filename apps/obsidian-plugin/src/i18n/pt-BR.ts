export const ptBR = {
  pluginName: 'VaultBridge',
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
    title: 'Configurações do VaultBridge',
    sectionAccount: 'Servidor e Conta',
    sectionVault: 'Cofre e Dispositivo',
    sectionSync: 'Sincronização e Segurança',
    languageName: 'Idioma da interface',
    languageDesc: 'Escolha entre Português (Brasil) ou English.',
    serverUrlName: 'URL do servidor',
    serverUrlDesc: 'Endereço HTTPS do seu servidor VaultBridge (ex: https://sync.seudominio.com).',
    connectionStatusName: 'Status da conexão e conta',
    deviceNameName: 'Nome deste dispositivo',
    deviceNameDesc: 'Identificação visível na lista de dispositivos conectados e em cópias de conflito.',
    linkedVaultName: 'Cofre vinculado',
    autoSyncName: 'Sincronização automática',
    autoSyncDesc: 'Sincroniza alterações automaticamente enquanto o aplicativo estiver aberto.',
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
    syncNotConfigured: 'Configure a URL do servidor e conecte sua conta nas configurações do VaultBridge.',
    vaultLocked: 'Desbloqueie o cofre com sua senha de criptografia para sincronizar.',
    syncCompleted: 'Sincronização concluída com sucesso.',
    deviceRevoked: 'Este dispositivo foi revogado remotamente. As chaves locais foram limpas por segurança.',
  },
};

export type TranslationDictionary = typeof ptBR;

export const en: TranslationDictionary = {
  pluginName: 'VaultBridge',
  status: {
    synced: 'Synced',
    syncing: 'Syncing...',
    offline: 'Offline',
    error: 'Sync error',
    conflict_pending: 'Conflict pending',
  },
  connection: {
    wsOnline: 'Real-time channel connected (WSS)',
    wsOffline: 'Real-time channel disconnected',
    authenticated: 'Authenticated',
    unauthenticated: 'Not connected',
  },
  settings: {
    title: 'VaultBridge Settings',
    sectionAccount: 'Server and Account',
    sectionVault: 'Vault and Device',
    sectionSync: 'Sync and Security',
    languageName: 'Interface language',
    languageDesc: 'Choose between Português (Brasil) or English.',
    serverUrlName: 'Server URL',
    serverUrlDesc: 'HTTPS address of your self-hosted VaultBridge server (e.g. https://sync.yourdomain.com).',
    connectionStatusName: 'Connection and account status',
    deviceNameName: 'Device name',
    deviceNameDesc: 'Identifier shown in connected devices and conflict copy filenames.',
    linkedVaultName: 'Linked vault',
    autoSyncName: 'Automatic sync',
    autoSyncDesc: 'Automatically synchronize changes in the background while the app is open.',
    reconcileIntervalName: 'Reconciliation interval (seconds)',
    reconcileIntervalDesc: 'How often to perform a full scan to detect external or offline changes.',
    maxFileSizeName: 'Max file size (MB)',
    maxFileSizeDesc: 'Local upload limit for attachments, images, and PDFs (default: 50 MB).',
    conflictStrategyName: 'Conflict resolution',
    conflictStrategyDesc: 'Choose how simultaneous edits on multiple devices are preserved.',
    conflictSafeAutoCopy: 'Create conflict copy automatically (Safe)',
    conflictManual: 'Wait for manual resolution',
    retentionDaysName: 'Deleted files retention (days)',
    retentionDaysDesc: 'Default period deleted files remain recoverable in remote trash.',
    keepKeyInMemoryName: 'Prompt for encryption passphrase on startup',
    keepKeyInMemoryDesc: 'Keep vault keys in RAM only, requiring unlock every time the app opens.',
  },
  commands: {
    openSyncPanel: 'Open sync panel',
    syncNow: 'Sync now',
    manageVaults: 'Manage synced vaults',
    manageDevices: 'Manage connected devices',
    openConflicts: 'View pending conflicts',
    openTrash: 'Recover deleted files (Trash)',
  },
  notices: {
    syncNotConfigured: 'Configure the server URL and sign in under VaultBridge settings.',
    vaultLocked: 'Unlock the vault with your encryption passphrase to sync.',
    syncCompleted: 'Synchronization completed successfully.',
    deviceRevoked: 'This device was revoked remotely. Local keys were cleared for security.',
  },
};

export type SupportedLocale = 'pt-BR' | 'en';

const dictionaries: Record<SupportedLocale, TranslationDictionary> = {
  'pt-BR': ptBR,
  en,
};

export function getTranslations(locale: SupportedLocale = 'pt-BR'): TranslationDictionary {
  return dictionaries[locale] ?? ptBR;
}
