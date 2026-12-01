'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const EVENTS = new Set([
  'status:update',
  'terminal:data',
  'terminal:state',
  'embedded:state',
  'window:maximized',
  'config:changed',
  'toast',
]);

function invoke(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args);
}

contextBridge.exposeInMainWorld('aurora', {
  bootstrap: () => invoke('app:bootstrap'),
  on: (event, callback) => {
    if (!EVENTS.has(event) || typeof callback !== 'function') return () => {};
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on(event, handler);
    return () => ipcRenderer.removeListener(event, handler);
  },
  window: {
    minimize: () => invoke('window:minimize'),
    toggleMaximize: () => invoke('window:toggle-maximize'),
    close: () => invoke('window:close'),
    quit: () => invoke('app:quit'),
    onMaximize: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const handler = (_event, value) => callback(value);
      ipcRenderer.on('window:maximized', handler);
      return () => ipcRenderer.removeListener('window:maximized', handler);
    },
  },
  services: {
    start: (id) => invoke('service:start', id),
    stop: (id) => invoke('service:stop', id),
    restart: (id) => invoke('service:restart', id),
    startAll: () => invoke('service:start-all'),
    status: () => invoke('service:status'),
    checkEnv: () => invoke('service:check-env'),
  },
  terminals: {
    start: (id) => invoke('terminal:start', id),
    stop: (id) => invoke('terminal:stop', id),
    restart: (id) => invoke('terminal:restart', id),
    write: (id, data) => invoke('terminal:write', id, data),
    resize: (id, cols, rows) => invoke('terminal:resize', id, cols, rows),
    clear: (id) => invoke('terminal:clear', id),
    buffer: (id) => invoke('terminal:buffer', id),
    snapshot: () => invoke('terminal:snapshot'),
  },
  embedded: {
    activate: (id) => invoke('embedded:activate', id),
    deactivate: () => invoke('embedded:deactivate'),
    setBounds: (bounds) => invoke('embedded:set-bounds', bounds),
    reload: (id) => invoke('embedded:reload', id),
    home: (id) => invoke('embedded:home', id),
    back: (id) => invoke('embedded:back', id),
    forward: (id) => invoke('embedded:forward', id),
    zoom: (id, delta) => invoke('embedded:zoom', id, delta),
    openExternal: (id) => invoke('embedded:open-external', id),
    devtools: (id) => invoke('embedded:devtools', id),
  },
  config: {
    get: () => invoke('config:get'),
    save: (patch) => invoke('config:save', patch),
    reset: () => invoke('config:reset'),
    openFolder: () => invoke('config:open-folder'),
  },
  system: {
    stats: () => invoke('system:stats'),
  },
  ui: {
    openExternal: (url) => invoke('ui:open-external', url),
    openPath: (target) => invoke('ui:open-path', target),
    showItem: (target) => invoke('ui:show-item', target),
    pickFile: (options) => invoke('ui:pick-file', options),
    confirm: (options) => invoke('ui:confirm', options),
  },
});
