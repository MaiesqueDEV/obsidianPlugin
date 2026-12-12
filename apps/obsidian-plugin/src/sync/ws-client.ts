import type { WsClientMessage, WsServerMessage } from '@vaultbridge/sync-protocol';

export interface WsClientCallbacks {
  getServerUrl: () => string;
  getAccessToken: () => string | null;
  getVaultId: () => string | null;
  onVaultChanged: (vaultId: string, latestSeq: number) => void;
  onConnectionStateChange: (connected: boolean) => void;
  onRevoked: (reason: string) => void;
}

/**
 * Cliente WebSocket compatível com Desktop (Electron) e Mobile (Android/iOS).
 * Autentica via primeiro frame pós-conexão (nunca passa JWT na URL) e reconecta com backoff exponencial.
 */
export class VaultBridgeWsClient {
  private readonly callbacks: WsClientCallbacks;
  private socket: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private stopped = true;

  constructor(callbacks: WsClientCallbacks) {
    this.callbacks = callbacks;
  }

  start(): void {
    this.stopped = false;
    this.reconnectAttempt = 0;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket) {
      this.socket.close(1000, 'Client stopped');
      this.socket = null;
    }
    this.callbacks.onConnectionStateChange(false);
  }

  private buildWsUrl(): string | null {
    const raw = this.callbacks.getServerUrl().trim().replace(/\/+$/, '');
    if (!raw) return null;
    if (raw.startsWith('https://')) {
      return `wss://${raw.slice('https://'.length)}/api/v1/ws`;
    }
    if (raw.startsWith('http://')) {
      return `ws://${raw.slice('http://'.length)}/api/v1/ws`;
    }
    return null;
  }

  private send(msg: WsClientMessage): void {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(msg));
    }
  }

  private connect(): void {
    if (this.stopped) return;
    if (typeof WebSocket === 'undefined') return;

    const url = this.buildWsUrl();
    const token = this.callbacks.getAccessToken();
    if (!url || !token) {
      this.scheduleReconnect();
      return;
    }

    try {
      const ws = new WebSocket(url);
      this.socket = ws;

      ws.onopen = () => {
        this.reconnectAttempt = 0;
        const currentToken = this.callbacks.getAccessToken();
        if (currentToken) {
          this.send({ type: 'auth', accessToken: currentToken });
        }
      };

      ws.onmessage = (event) => {
        let msg: WsServerMessage;
        try {
          msg = JSON.parse(String(event.data)) as WsServerMessage;
        } catch {
          return;
        }

        if (msg.type === 'authenticated') {
          this.callbacks.onConnectionStateChange(true);
          const vaultId = this.callbacks.getVaultId();
          if (vaultId) {
            this.send({ type: 'subscribe', vaultId });
          }
          return;
        }

        if (msg.type === 'ping') {
          this.send({ type: 'pong', ts: msg.ts });
          return;
        }

        if (msg.type === 'vault_changed') {
          this.callbacks.onVaultChanged(msg.vaultId, msg.latestSeq);
          return;
        }

        if (msg.type === 'revoked') {
          this.stop();
          this.callbacks.onRevoked(msg.reason);
        }
      };

      ws.onclose = () => {
        this.socket = null;
        this.callbacks.onConnectionStateChange(false);
        if (!this.stopped) {
          this.scheduleReconnect();
        }
      };

      ws.onerror = () => {
        ws.close();
      };
    } catch {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const baseDelay = Math.min(1000 * 2 ** this.reconnectAttempt, 60_000);
    const jitter = Math.floor(Math.random() * 500);
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, baseDelay + jitter);
  }
}
