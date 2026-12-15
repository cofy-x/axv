// AXV Apps SDK v2. Loaded from /app-bundle/<token>/_axv/sdk.js inside sandboxed apps.
// Communicates exclusively over the host-transferred MessagePort.
(() => {
  if (globalThis.axv) return;

  let port;
  let initialized = false;
  let sequence = 0;
  let resolveReady;
  let initPayload = null;
  const pending = new Map();
  const listeners = new Set();
  const ready = new Promise((resolve) => {
    resolveReady = resolve;
  });

  function applyTheme(theme) {
    if (!theme || typeof theme !== 'object') return;
    const root = document.documentElement;
    if (!root) return;
    if (theme.tokens && typeof theme.tokens === 'object') {
      for (const [name, value] of Object.entries(theme.tokens)) {
        if (
          typeof name === 'string' &&
          name.startsWith('--ns-') &&
          typeof value === 'string'
        ) {
          root.style.setProperty(name, value);
        }
      }
    }
    if (typeof theme.wallpaper === 'string') {
      root.dataset.axvWallpaper = theme.wallpaper;
    }
  }

  function emit(message) {
    for (const listener of listeners) {
      try {
        listener(message);
      } catch {
        // Ignore app listener errors so one subscriber cannot break others.
      }
    }
  }

  function request(method, params) {
    if (!port || !initialized) {
      return Promise.reject(new Error('The connection to AXV is not ready.'));
    }
    const id = String(++sequence);
    return new Promise((resolve, reject) => {
      const timer = globalThis.setTimeout(() => {
        pending.delete(id);
        const error = new Error('AXV did not answer in time.');
        error.code = 'timeout';
        reject(error);
      }, 20000);
      pending.set(id, { resolve, reject, timer });
      port.postMessage({ type: 'request', id, method, params });
    });
  }

  function receive(event) {
    const message = event.data;
    if (!message || typeof message.type !== 'string') return;
    if (message.type === 'init' && !initialized) {
      initialized = true;
      initPayload = message;
      if (message.theme) applyTheme(message.theme);
      resolveReady(message);
    } else if (message.type === 'response' && typeof message.id === 'string') {
      const call = pending.get(message.id);
      if (!call) return;
      pending.delete(message.id);
      globalThis.clearTimeout(call.timer);
      if (message.error) {
        const error = new Error(message.error.message || 'The request failed.');
        error.code = message.error.code || 'app_error';
        call.reject(error);
      } else {
        call.resolve(message.result);
      }
    } else if (initialized) {
      if (message.type === 'theme') {
        applyTheme(message.theme);
      }
      if (message.type === 'lifecycle' || message.type === 'theme') {
        emit(message);
      }
    }
  }

  globalThis.addEventListener('message', (event) => {
    if (
      port ||
      event.source !== globalThis.parent ||
      !event.data ||
      event.data.axv !== 'connect' ||
      event.data.version !== 2 ||
      typeof event.data.nonce !== 'string' ||
      !event.data.nonce ||
      event.ports.length !== 1
    ) {
      return;
    }
    port = event.ports[0];
    port.onmessage = receive;
    port.start();
    port.postMessage({ type: 'ready', nonce: event.data.nonce });
  });

  function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function base64ToBytes(base64) {
    const binary = atob(base64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }

  const kv = Object.freeze({
    get: (key) => request('kv.get', { key }),
    set: (key, value, options) =>
      request('kv.set', {
        key,
        value,
        ...(options && options.expectedRevision !== undefined
          ? { expectedRevision: options.expectedRevision }
          : {}),
      }),
    delete: (key, options) =>
      request('kv.delete', {
        key,
        ...(options && options.expectedRevision !== undefined
          ? { expectedRevision: options.expectedRevision }
          : {}),
      }),
    list: (options) => request('kv.list', options || {}),
  });

  const blob = Object.freeze({
    async put(key, data, options) {
      let bytes;
      let contentType =
        (options && options.contentType) || 'application/octet-stream';
      if (data instanceof Uint8Array) {
        bytes = data;
      } else if (data instanceof ArrayBuffer) {
        bytes = new Uint8Array(data);
      } else if (typeof Blob !== 'undefined' && data instanceof Blob) {
        if (!options || !options.contentType) {
          contentType = data.type || contentType;
        }
        bytes = new Uint8Array(await data.arrayBuffer());
      } else if (typeof data === 'string') {
        bytes = new TextEncoder().encode(data);
        if (!options || !options.contentType)
          contentType = 'text/plain; charset=utf-8';
      } else {
        throw new Error('Unsupported blob data type.');
      }
      return request('blob.put', {
        key,
        contentType,
        dataBase64: bytesToBase64(bytes),
        ...(options && options.expectedRevision !== undefined
          ? { expectedRevision: options.expectedRevision }
          : {}),
      });
    },
    async get(key) {
      const result = await request('blob.get', { key });
      if (!result || !result.exists) return result;
      return {
        ...result,
        bytes: base64ToBytes(result.dataBase64 || ''),
      };
    },
    delete: (key, options) =>
      request('blob.delete', {
        key,
        ...(options && options.expectedRevision !== undefined
          ? { expectedRevision: options.expectedRevision }
          : {}),
      }),
    list: (options) => request('blob.list', options || {}),
  });

  const http = Object.freeze({
    fetch: (url, options) =>
      request('http.fetch', {
        url,
        ...(options || {}),
      }),
  });

  const clipboard = Object.freeze({
    writeText: (text) => request('clipboard.writeText', { text }),
    readText: () => request('clipboard.readText'),
  });

  const notifications = Object.freeze({
    send: (payload) => request('notifications.send', payload),
  });

  const windowApi = Object.freeze({
    focus: () => request('window.focus'),
    setTitle: (title) => request('window.setTitle', { title }),
  });

  globalThis.axv = Object.freeze({
    apiVersion: 2,
    ready,
    request,
    kv,
    blob,
    http,
    clipboard,
    notifications,
    window: windowApi,
    get info() {
      return initPayload;
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
})();
