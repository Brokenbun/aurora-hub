'use strict';

const { WebContentsView, Menu, shell } = require('electron');

const EMBEDDED = {
  gscore: {
    title: 'GsCore Web 控制台',
    urlKey: 'gscore',
    partition: 'persist:aurora-gscore',
  },
};

function chromeUserAgent() {
  const chrome = process.versions.chrome || '152.0.0.0';
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

class EmbeddedManager {
  constructor({ window, config, logger, onState }) {
    this.window = window;
    this.config = config;
    this.logger = logger;
    this.onState = onState || (() => {});
    this.entries = new Map();
    this.currentId = null;
    this.bounds = { x: 0, y: 0, width: 0, height: 0 };
    this.userAgent = chromeUserAgent();
    this._destroyed = false;
  }

  _blankEntry(id) {
    return {
      id,
      view: null,
      loadedUrl: null,
      loading: false,
      failed: false,
      error: null,
      title: EMBEDDED[id].title,
      canGoBack: false,
      canGoForward: false,
      visible: false,
    };
  }

  _state(entry) {
    if (!entry) return null;
    const webContents = entry.view?.webContents;
    return {
      id: entry.id,
      visible: entry.visible && this.currentId === entry.id,
      loading: entry.loading,
      failed: entry.failed,
      error: entry.error,
      title: entry.title,
      url: webContents && !webContents.isDestroyed() ? webContents.getURL() : entry.loadedUrl,
      canGoBack: entry.canGoBack,
      canGoForward: entry.canGoForward,
      loaded: Boolean(entry.loadedUrl),
    };
  }

  snapshot() {
    const out = {};
    for (const id of Object.keys(EMBEDDED)) {
      const entry = this.entries.get(id);
      out[id] = entry ? this._state(entry) : this._state(this._blankEntry(id));
    }
    out.active = this.currentId;
    return out;
  }

  _emit(id) {
    this.onState(id, this.snapshot());
  }

  _homeUrl(id) {
    return this.config.get().urls[EMBEDDED[id].urlKey];
  }

  _ensure(id) {
    let entry = this.entries.get(id);
    if (entry?.view && !entry.view.webContents.isDestroyed()) return entry;
    entry = this.entries.get(id) || this._blankEntry(id);
    const home = this._homeUrl(id);
    const view = new WebContentsView({
      webPreferences: {
        partition: EMBEDDED[id].partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    entry.view = view;
    entry.loadedUrl = null;
    entry.failed = false;
    entry.error = null;
    entry.visible = false;
    view.setBackgroundColor('#0b0f14');
    view.setVisible(false);
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    this.window.contentView.addChildView(view);
    const wc = view.webContents;
    try {
      wc.setUserAgent(this.userAgent);
    } catch {
      /* ignore */
    }

    wc.on('did-start-loading', () => {
      entry.loading = true;
      this._emit(id);
    });
    wc.on('did-stop-loading', () => {
      entry.loading = false;
      this._updateNav(entry);
      this._emit(id);
    });
    wc.on('did-finish-load', () => {
      entry.loading = false;
      entry.failed = false;
      entry.error = null;
      entry.loadedUrl = wc.getURL();
      this._updateNav(entry);
      if (this.currentId === id) {
        this._applyBounds(entry);
        view.setVisible(true);
        entry.visible = true;
      }
      this._emit(id);
    });
    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (errorCode === -3) return;
      if (!isMainFrame) return;
      entry.loading = false;
      entry.failed = true;
      entry.error = `${errorDescription} (${errorCode})`;
      entry.visible = false;
      view.setVisible(false);
      this.logger.warn('embedded load failed', id, validatedURL, entry.error);
      this._emit(id);
    });
    wc.on('did-navigate', (_event, url) => {
      entry.loadedUrl = url;
      this._updateNav(entry);
      this._emit(id);
    });
    wc.on('did-navigate-in-page', (_event, url) => {
      entry.loadedUrl = url;
      this._updateNav(entry);
      this._emit(id);
    });
    wc.on('page-title-updated', (_event, title) => {
      entry.title = title || EMBEDDED[id].title;
      this._emit(id);
    });
    wc.on('render-process-gone', (_event, details) => {
      entry.failed = true;
      entry.error = `页面进程退出：${details.reason}`;
      entry.visible = false;
      view.setVisible(false);
      this._emit(id);
    });
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const ctrl = input.control || input.meta;
      if (input.key === 'F5' || (ctrl && input.key.toLowerCase() === 'r')) {
        wc.reload();
        event.preventDefault();
      } else if (input.key === 'F12' || (ctrl && input.shift && input.key.toLowerCase() === 'i')) {
        wc.toggleDevTools();
        event.preventDefault();
      } else if (input.alt && input.key === 'ArrowLeft') {
        if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
        event.preventDefault();
      } else if (input.alt && input.key === 'ArrowRight') {
        if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
        event.preventDefault();
      }
    });
    wc.on('context-menu', (_event, params) => {
      const template = [];
      if (wc.navigationHistory.canGoBack()) {
        template.push({ label: '后退', click: () => wc.navigationHistory.goBack() });
      }
      if (wc.navigationHistory.canGoForward()) {
        template.push({ label: '前进', click: () => wc.navigationHistory.goForward() });
      }
      if (template.length) template.push({ type: 'separator' });
      template.push({ label: '刷新', click: () => wc.reload() });
      template.push({ label: '回到首页', click: () => this.home(id) });
      template.push({ type: 'separator' });
      if (params.isEditable) {
        template.push({ role: 'cut', label: '剪切' });
        template.push({ role: 'copy', label: '复制' });
        template.push({ role: 'paste', label: '粘贴' });
        template.push({ role: 'selectAll', label: '全选' });
      } else if (params.selectionText) {
        template.push({ role: 'copy', label: '复制' });
      }
      template.push({ type: 'separator' });
      template.push({ label: '在浏览器中打开', click: () => this.openExternal(id) });
      template.push({ label: '开发者工具', click: () => wc.openDevTools({ mode: 'detach' }) });
      Menu.buildFromTemplate(template).popup({ window: this.window });
    });

    wc.setWindowOpenHandler(({ url }) => {
      this._openUrl(url);
      return { action: 'deny' };
    });

    wc.on('will-navigate', (event, url) => {
      try {
        const parsed = new URL(url);
        if (!['http:', 'https:'].includes(parsed.protocol)) event.preventDefault();
      } catch {
        event.preventDefault();
      }
    });

    this.entries.set(id, entry);
    entry.loadedUrl = home;
    wc.loadURL(home).catch(() => {
      /* did-fail-load handles this */
    });
    return entry;
  }

  _openUrl(url) {
    try {
      const parsed = new URL(url);
      if (['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
        shell.openExternal(url);
      }
    } catch {
      /* ignore */
    }
  }

  _updateNav(entry) {
    const wc = entry.view?.webContents;
    if (!wc || wc.isDestroyed()) return;
    entry.canGoBack = wc.navigationHistory.canGoBack();
    entry.canGoForward = wc.navigationHistory.canGoForward();
  }

  _applyBounds(entry) {
    if (!entry?.view || entry.view.webContents.isDestroyed()) return;
    const b = this.bounds;
    if (!b || b.width < 8 || b.height < 8) {
      entry.view.setVisible(false);
      entry.visible = false;
      return;
    }
    entry.view.setBounds({
      x: Math.round(b.x),
      y: Math.round(b.y),
      width: Math.max(1, Math.round(b.width)),
      height: Math.max(1, Math.round(b.height)),
    });
  }

  activate(id) {
    if (!EMBEDDED[id] || this._destroyed) return { ok: false, error: '未知嵌入页面' };
    if (this.currentId && this.currentId !== id) this._hide(this.currentId);
    const entry = this._ensure(id);
    this.currentId = id;
    this._applyBounds(entry);
    entry.view.setVisible(true);
    entry.visible = true;
    this._emit(id);
    return { ok: true, state: this._state(entry) };
  }

  _hide(id) {
    const entry = this.entries.get(id);
    if (!entry?.view) return;
    entry.visible = false;
    try {
      entry.view.setVisible(false);
    } catch {
      /* ignore */
    }
  }

  deactivate() {
    if (this.currentId) this._hide(this.currentId);
    const previous = this.currentId;
    this.currentId = null;
    if (previous) this._emit(previous);
    return { ok: true };
  }

  setBounds(bounds) {
    if (!bounds || typeof bounds !== 'object') return { ok: false };
    const width = Number(bounds.width);
    const height = Number(bounds.height);
    const x = Number(bounds.x);
    const y = Number(bounds.y);
    if (![x, y, width, height].every(Number.isFinite)) return { ok: false };
    this.bounds = { x, y, width, height };
    if (this.currentId) {
      const entry = this.entries.get(this.currentId);
      if (entry?.view) this._applyBounds(entry);
    }
    return { ok: true };
  }

  reload(id) {
    const entry = this.entries.get(id);
    if (!entry?.view) return { ok: false };
    try {
      entry.failed = false;
      entry.error = null;
      entry.view.webContents.reload();
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  home(id) {
    const entry = this.entries.get(id);
    if (!entry?.view) return { ok: false };
    entry.failed = false;
    entry.error = null;
    entry.view.webContents.loadURL(this._homeUrl(id)).catch(() => {});
    return { ok: true };
  }

  back(id) {
    const entry = this.entries.get(id);
    if (!entry?.view) return { ok: false };
    if (entry.view.webContents.navigationHistory.canGoBack()) {
      entry.view.webContents.navigationHistory.goBack();
    }
    return { ok: true };
  }

  forward(id) {
    const entry = this.entries.get(id);
    if (!entry?.view) return { ok: false };
    if (entry.view.webContents.navigationHistory.canGoForward()) {
      entry.view.webContents.navigationHistory.goForward();
    }
    return { ok: true };
  }

  zoom(id, delta) {
    const entry = this.entries.get(id);
    if (!entry?.view) return { ok: false, level: 0 };
    const wc = entry.view.webContents;
    const next = Math.max(-3, Math.min(3, wc.getZoomLevel() + Number(delta || 0)));
    wc.setZoomLevel(next);
    return { ok: true, level: next };
  }

  openExternal(id) {
    const entry = this.entries.get(id);
    const url = entry?.view?.webContents.getURL() || this._homeUrl(id);
    this._openUrl(url);
    return { ok: true };
  }

  devtools(id) {
    const entry = this.entries.get(id);
    if (!entry?.view) return { ok: false };
    entry.view.webContents.openDevTools({ mode: 'detach' });
    return { ok: true };
  }

  onResize() {
    if (!this.currentId) return;
    const entry = this.entries.get(this.currentId);
    if (entry) this._applyBounds(entry);
  }

  destroy() {
    this._destroyed = true;
    for (const entry of this.entries.values()) {
      try {
        if (entry.view && !entry.view.webContents.isDestroyed()) {
          this.window.contentView.removeChildView(entry.view);
          entry.view.webContents.close();
        }
      } catch {
        /* ignore */
      }
    }
    this.entries.clear();
  }
}

module.exports = { EmbeddedManager, EMBEDDED };
