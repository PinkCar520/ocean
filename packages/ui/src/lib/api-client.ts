/** Shared JSON and streaming transport; host-specific policies are injected. */
export interface ApiError extends Error {
  status?: number;
  data?: any;
  /** Transport failure class for localized presentation
   * (docs/specs/notification-reliability.md §2). */
  code?: 'network' | 'gateway';
}

export interface ApiTransportPolicy {
  getToken: () => string | null;
  resolveInput: (input: RequestInfo | URL) => RequestInfo | URL;
  onUnauthorized: () => void;
  fetch?: typeof globalThis.fetch;
}

function getDesktopAuthToken(): string | null {
  if (typeof window === 'undefined' || window.location.protocol !== 'file:') return null;
  return localStorage.getItem('ocean_auth_token');
}

export function resolveDesktopApiInput(input: RequestInfo | URL): RequestInfo | URL {
  if (typeof input !== 'string' || !input.startsWith('/api') ||
      typeof window === 'undefined' || window.location.protocol !== 'file:') return input;
  const base = (import.meta as any).env?.VITE_API_BASE_URL || 'http://localhost:3000';
  return base + input;
}

export function redirectUnauthorized() {
  if (typeof window === 'undefined') return;
  if (window.location.protocol === 'file:') localStorage.removeItem('ocean_auth_token');
  if (!window.location.pathname.startsWith('/auth')) window.location.href = '/auth';
}

export function createApiTransport({ getToken, resolveInput, onUnauthorized, fetch: fetchImpl }: ApiTransportPolicy) {
  const fetchWithAuth = async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const token = getToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    return (fetchImpl ?? globalThis.fetch)(resolveInput(input), { credentials: 'same-origin', ...init, headers });
  };

  async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
    const headers = new Headers(options.headers);
    if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    // Capture the credential used by this request: a late 401 from a previous
    // legacy Desktop credential must not invalidate the current credential.
    const requestToken = getToken();
    try {
      const response = await fetchWithAuth(url, { ...options, headers });
  
      // 3. 处理成功但无内容的响应 (204 No Content)
      if (response.status === 204) return {} as T;
  
      // 4. 统一 HTTP 错误处理
      if (!response.ok) {
        const statusLabel = [response.status, response.statusText].filter(Boolean).join(' ');
        const error: ApiError = new Error(`HTTP ${statusLabel}`);
        error.status = response.status;
  
        try {
          error.data = await response.json();
        } catch {
          // Proxies can return an empty or non-JSON response; keep the HTTP status.
        }
  
        // Surface backend message to UI callers (e.g. upload validation errors).
        const serverMessage = Array.isArray(error.data?.message)
          ? error.data.message.join('; ')
          : error.data?.message;
        if (serverMessage && typeof serverMessage === 'string') {
          error.message = serverMessage;
        }
  
        // 4.1 自动处理登录失效
        if (response.status === 401 && requestToken === getToken()) {
          console.error('[API] Unauthorized, redirecting to login...');
          onUnauthorized();
        }
  
        // 4.2 友好化 502/504 错误
        if (response.status === 502 || response.status === 504) {
          const gatewayError: ApiError = new Error(
            '网关响应超时，请稍后重试或检查 CLI 节点状态');
          gatewayError.status = response.status;
          gatewayError.code = 'gateway';
          throw gatewayError;
        }
  
        throw error;
      }
  
      // 5. 自动解析 JSON
      return await response.json();
    } catch (err: any) {
      // 捕获网络断开等底层错误
      if (err.name === 'AbortError') throw err;
      console.error(`[API Error] ${url}:`, err.message);
      // A raw fetch TypeError ("Failed to fetch") never reaches the
      // user: transport failures carry a localized message + code.
      if (!err.code && typeof err.status !== 'number'
        && (err.name === 'TypeError'
          || /failed to fetch|networkerror|load failed/i.test(err.message ?? ''))) {
        const networkError: ApiError = new Error(
          '网络连接失败，请检查网络后重试');
        networkError.code = 'network';
        throw networkError;
      }
      throw err;
    }
  }
  
  /**
   * 快捷方法集
   */
  const api = {
    get: <T>(url: string, options?: RequestInit) =>
      request<T>(url, { ...options, method: 'GET' }),
  
    post: <T>(url: string, data?: any, options?: RequestInit) =>
      request<T>(url, {
        ...options,
        method: 'POST',
        body: data instanceof FormData ? data : JSON.stringify(data)
      }),
  
    put: <T>(url: string, data?: any, options?: RequestInit) =>
      request<T>(url, {
        ...options,
        method: 'PUT',
        body: data instanceof FormData ? data : JSON.stringify(data)
      }),
  
    patch: <T>(url: string, data?: any, options?: RequestInit) =>
      request<T>(url, {
        ...options,
        method: 'PATCH',
        body: data instanceof FormData ? data : JSON.stringify(data)
      }),
  
    delete: <T>(url: string, options?: RequestInit) =>
      request<T>(url, { ...options, method: 'DELETE' }),
  };
  return { api, fetch: fetchWithAuth, request };
}

// Compatibility boundary for existing non-chat consumers.
const legacy = createApiTransport({
  getToken: getDesktopAuthToken,
  resolveInput: resolveDesktopApiInput,
  onUnauthorized: redirectUnauthorized,
});
export const api = legacy.api;
export const request = legacy.request;
export const authFetch = legacy.fetch;
