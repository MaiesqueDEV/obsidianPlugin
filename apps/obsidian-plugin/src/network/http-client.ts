import { requestUrl } from 'obsidian';
import { ERROR_CODES } from '@vaultbridge/shared';

export interface HttpRequestOptions {
  url: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  body?: string | ArrayBuffer;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  json: unknown;
  arrayBuffer: ArrayBuffer;
  text: string;
}

export interface HttpTransport {
  request(options: HttpRequestOptions): Promise<HttpResponse>;
}

/**
 * Transporte padrão usando `requestUrl` da API oficial do Obsidian.
 * Compatível com Desktop (Electron) e Mobile (Android/iOS) sem bloqueios de CORS.
 */
export class ObsidianHttpTransport implements HttpTransport {
  async request(options: HttpRequestOptions): Promise<HttpResponse> {
    const res = await requestUrl({
      url: options.url,
      method: options.method,
      headers: options.headers,
      body: options.body,
      throw: false,
    });

    let parsedJson: unknown = null;
    try {
      parsedJson = res.json;
    } catch {
      parsedJson = null;
    }

    return {
      status: res.status,
      headers: res.headers,
      json: parsedJson,
      arrayBuffer: res.arrayBuffer,
      text: res.text,
    };
  }
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
  }
}

export interface VaultBridgeHttpClientOptions {
  getServerUrl: () => string;
  getAccessToken: () => string | null;
  refreshAccessToken: () => Promise<boolean>;
  onSessionRevoked: (code: string) => Promise<void>;
  transport?: HttpTransport;
}

export class VaultBridgeHttpClient {
  private readonly options: VaultBridgeHttpClientOptions;
  private readonly transport: HttpTransport;
  private activeRefreshPromise: Promise<boolean> | null = null;

  constructor(options: VaultBridgeHttpClientOptions) {
    this.options = options;
    this.transport = options.transport ?? new ObsidianHttpTransport();
  }

  private buildUrl(path: string): string {
    const base = this.options.getServerUrl().trim().replace(/\/+$/, '');
    if (!base) {
      throw new ApiClientError(0, 'NOT_CONFIGURED', 'URL do servidor não configurada.');
    }
    return `${base}${path.startsWith('/') ? path : `/${path}`}`;
  }

  private async runSingleFlightRefresh(): Promise<boolean> {
    if (!this.activeRefreshPromise) {
      this.activeRefreshPromise = this.options
        .refreshAccessToken()
        .finally(() => {
          this.activeRefreshPromise = null;
        });
    }
    return this.activeRefreshPromise;
  }

  async requestJson<T>(
    method: HttpRequestOptions['method'],
    path: string,
    options?: {
      body?: unknown;
      authenticated?: boolean;
      headers?: Record<string, string>;
    },
  ): Promise<T> {
    const authenticated = options?.authenticated ?? true;
    const execute = async (): Promise<HttpResponse> => {
      const headers: Record<string, string> = {
        ...(options?.headers ?? {}),
      };
      if (options?.body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      if (authenticated) {
        const token = this.options.getAccessToken();
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
      }

      return this.transport.request({
        url: this.buildUrl(path),
        method,
        headers,
        body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
    };

    let response = await execute();

    if (response.status === 401 && authenticated) {
      const refreshed = await this.runSingleFlightRefresh();
      if (refreshed) {
        response = await execute();
      }
    }

    if (response.status >= 200 && response.status < 300) {
      return response.json as T;
    }

    const errBody = response.json as { error?: { code?: string; message?: string } } | null;
    const code = errBody?.error?.code ?? `HTTP_${response.status}`;
    const message = errBody?.error?.message ?? `Erro na requisição (${response.status}).`;

    if (
      code === ERROR_CODES.DEVICE_REVOKED ||
      code === ERROR_CODES.TOKEN_REUSE_DETECTED
    ) {
      await this.options.onSessionRevoked(code);
    }

    throw new ApiClientError(response.status, code, message);
  }

  async requestBinary(
    method: 'GET' | 'PUT',
    path: string,
    options?: {
      body?: ArrayBuffer;
      headers?: Record<string, string>;
    },
  ): Promise<ArrayBuffer> {
    const execute = async (): Promise<HttpResponse> => {
      const headers: Record<string, string> = {
        ...(options?.headers ?? {}),
      };
      if (method === 'PUT') {
        headers['Content-Type'] = 'application/octet-stream';
      }
      const token = this.options.getAccessToken();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      return this.transport.request({
        url: this.buildUrl(path),
        method,
        headers,
        body: options?.body,
      });
    };

    let response = await execute();
    if (response.status === 401) {
      const refreshed = await this.runSingleFlightRefresh();
      if (refreshed) {
        response = await execute();
      }
    }

    if (response.status >= 200 && response.status < 300) {
      return response.arrayBuffer;
    }

    const errBody = response.json as { error?: { code?: string; message?: string } } | null;
    const code = errBody?.error?.code ?? `HTTP_${response.status}`;
    const message = errBody?.error?.message ?? `Erro na transferência (${response.status}).`;

    if (
      code === ERROR_CODES.DEVICE_REVOKED ||
      code === ERROR_CODES.TOKEN_REUSE_DETECTED
    ) {
      await this.options.onSessionRevoked(code);
    }

    throw new ApiClientError(response.status, code, message);
  }
}
