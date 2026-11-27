import EnvHttpProxyAgent from './vendor/undici/lib/dispatcher/env-http-proxy-agent.js';
import Dispatcher from './vendor/undici/lib/dispatcher/dispatcher.js';
import dispatcherAPI from './vendor/undici/lib/api/index.js';

// The pinned package's index.js installs these same methods (CONNECT is needed
// by ProxyAgent), but also initializes a global dispatcher. Load only the
// dispatcher API so existing image/video fetch routing remains untouched.
Object.assign(Dispatcher.prototype, dispatcherAPI);

// Native fetch otherwise imposes its own 300-second header/body deadlines.
// Keep transport deadlines outside the application's cancellable text budget.
// This dispatcher is only passed to text requests, never installed globally.
export function createTextDispatcher({ idleTimeoutMs, totalTimeoutMs, proxyEnv = process.env }) {
  for (const value of [idleTimeoutMs, totalTimeoutMs]) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError('Invalid text timeout');
  }
  return new EnvHttpProxyAgent({
    headersTimeout: totalTimeoutMs + 5000,
    bodyTimeout: idleTimeoutMs + 5000,
    httpProxy: proxyEnv.http_proxy ?? proxyEnv.HTTP_PROXY ?? '',
    httpsProxy: proxyEnv.https_proxy ?? proxyEnv.HTTPS_PROXY ?? '',
    noProxy: proxyEnv.no_proxy ?? proxyEnv.NO_PROXY ?? '',
  });
}

// Store only recognized machine codes, not error messages, URLs or headers.
export function transportErrorCode(error) {
  const allowed = new Set(['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT']);
  for (let item = error, depth = 0; item && depth < 4; item = item.cause, depth++) {
    if (allowed.has(item.code)) return item.code;
  }
  return null;
}
