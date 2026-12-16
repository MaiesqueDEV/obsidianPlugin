import type {
  AuthTokensResponse,
  CreateVaultRequest,
  Platform,
  UpdateVaultRequest,
} from '@vaultbridge/shared';
import type { DeviceKeyStore } from '../crypto/keystore.js';
import {
  VaultBridgeHttpClient,
  type HttpTransport,
} from '../network/http-client.js';

export interface AuthSessionState {
  user: AuthTokensResponse['user'] | null;
  device: AuthTokensResponse['device'] | null;
  authenticated: boolean;
}

export interface RemoteDeviceInfo {
  id: string;
  name: string;
  platform: Platform;
  appVersion: string;
  isCurrent: boolean;
  status: 'active' | 'revoked';
  createdAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
}

export interface RemoteVaultInfo {
  id: string;
  displayName?: string | null;
  encryptedNameBase64: string;
  vaultSaltBase64: string;
  kdfParams: CreateVaultRequest['kdfParams'];
  wrappedVmkBase64: string;
  recoveryWrappedVmkBase64: string | null;
  keyVersion: number;
  currentSeq: number;
  retentionDays: number;
  maxRevisionsPerFile: number;
  createdAt: string;
  updatedAt: string;
  stats?: {
    deviceCount: number;
    fileCount: number;
    totalEncryptedBytes: number;
  };
}

export interface AuthServiceOptions {
  getServerUrl: () => string;
  keyStore: DeviceKeyStore;
  transport?: HttpTransport;
  onSessionRevoked?: (code: string) => void;
  onDeviceIdAssigned?: (deviceId: string) => Promise<void>;
}

export class AuthService {
  private readonly keyStore: DeviceKeyStore;
  private readonly options: AuthServiceOptions;
  readonly http: VaultBridgeHttpClient;

  // Access Token permanece ESTRITAMENTE em memória RAM
  private accessToken: string | null = null;
  private state: AuthSessionState = {
    user: null,
    device: null,
    authenticated: false,
  };

  constructor(options: AuthServiceOptions) {
    this.options = options;
    this.keyStore = options.keyStore;
    this.http = new VaultBridgeHttpClient({
      getServerUrl: options.getServerUrl,
      getAccessToken: () => this.accessToken,
      refreshAccessToken: () => this.refreshSession(),
      onSessionRevoked: async (code) => {
        await this.handleRevocation(code);
      },
      transport: options.transport,
    });
  }

  getSessionState(): AuthSessionState {
    return { ...this.state };
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  private async applyTokens(res: AuthTokensResponse): Promise<void> {
    this.accessToken = res.accessToken;
    this.state = {
      user: res.user,
      device: res.device,
      authenticated: true,
    };
    await this.keyStore.saveRefreshToken(res.refreshToken);
    if (this.options.onDeviceIdAssigned) {
      await this.options.onDeviceIdAssigned(res.device.id);
    }
  }

  private async handleRevocation(code: string): Promise<void> {
    this.accessToken = null;
    this.state = { user: null, device: null, authenticated: false };
    await this.keyStore.wipeAllSecrets();
    this.options.onSessionRevoked?.(code);
  }

  async register(input: {
    email: string;
    password: string;
    deviceName: string;
    platform: Platform;
    appVersion: string;
    inviteCode?: string;
  }): Promise<AuthTokensResponse> {
    const res = await this.http.requestJson<AuthTokensResponse>('POST', '/api/v1/auth/register', {
      body: input,
      authenticated: false,
    });
    await this.applyTokens(res);
    return res;
  }

  async login(input: {
    email: string;
    password: string;
    deviceId?: string;
    deviceName: string;
    platform: Platform;
    appVersion: string;
  }): Promise<AuthTokensResponse> {
    const res = await this.http.requestJson<AuthTokensResponse>('POST', '/api/v1/auth/login', {
      body: input,
      authenticated: false,
    });
    await this.applyTokens(res);
    return res;
  }

  async refreshSession(): Promise<boolean> {
    const refreshToken = await this.keyStore.loadRefreshToken();
    if (!refreshToken) {
      this.accessToken = null;
      this.state = { user: null, device: null, authenticated: false };
      return false;
    }

    try {
      const res = await this.http.requestJson<AuthTokensResponse>('POST', '/api/v1/auth/refresh', {
        body: { refreshToken },
        authenticated: false,
      });
      await this.applyTokens(res);
      return true;
    } catch {
      this.accessToken = null;
      this.state = { user: null, device: null, authenticated: false };
      return false;
    }
  }

  async logout(): Promise<void> {
    try {
      if (this.accessToken) {
        await this.http.requestJson('POST', '/api/v1/auth/logout', { authenticated: true });
      }
    } catch {
      // Mesmo offline, garante limpeza local dos segredos
    } finally {
      this.accessToken = null;
      this.state = { user: null, device: null, authenticated: false };
      await this.keyStore.wipeAllSecrets();
    }
  }

  async listDevices(): Promise<RemoteDeviceInfo[]> {
    const res = await this.http.requestJson<{ devices: RemoteDeviceInfo[] }>('GET', '/api/v1/devices');
    return res.devices;
  }

  async renameDevice(deviceId: string, name: string): Promise<void> {
    await this.http.requestJson('PATCH', `/api/v1/devices/${deviceId}`, { body: { name } });
  }

  async revokeDevice(deviceId: string): Promise<void> {
    await this.http.requestJson('DELETE', `/api/v1/devices/${deviceId}`);
  }

  async deleteRevokedDevice(deviceId: string): Promise<void> {
    await this.http.requestJson('DELETE', `/api/v1/devices/${deviceId}?permanent=true`);
  }

  async listVaults(): Promise<RemoteVaultInfo[]> {
    const res = await this.http.requestJson<{ vaults: RemoteVaultInfo[] }>('GET', '/api/v1/vaults');
    return res.vaults;
  }

  async createVault(payload: CreateVaultRequest): Promise<RemoteVaultInfo> {
    const res = await this.http.requestJson<{ vault: RemoteVaultInfo }>('POST', '/api/v1/vaults', {
      body: payload,
    });
    return res.vault;
  }

  async updateVault(vaultId: string, payload: UpdateVaultRequest): Promise<RemoteVaultInfo> {
    const res = await this.http.requestJson<{ vault: RemoteVaultInfo }>(
      'PATCH',
      `/api/v1/vaults/${vaultId}`,
      { body: payload },
    );
    return res.vault;
  }

  async deleteVault(vaultId: string): Promise<void> {
    await this.http.requestJson('DELETE', `/api/v1/vaults/${vaultId}`);
  }

  async getVault(vaultId: string): Promise<{ vault: RemoteVaultInfo; devices: Array<Record<string, unknown>> }> {
    return this.http.requestJson('GET', `/api/v1/vaults/${vaultId}`);
  }

  async linkCurrentDeviceToVault(vaultId: string): Promise<void> {
    await this.http.requestJson('POST', `/api/v1/vaults/${vaultId}/devices`, { body: {} });
  }
}
