'use strict';

const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { ipcMain, dialog, shell, app } = require('electron');
const { isFile } = require('./utils');

function percent(value, total) {
  if (!total) return 0;
  return Math.max(0, Math.min(100, Math.round((value / total) * 100)));
}

let previousCpu = os.cpus().map((cpu) => cpu.times);

function cpuUsage() {
  const current = os.cpus();
  let idleDelta = 0;
  let totalDelta = 0;
  current.forEach((cpu, index) => {
    const prev = previousCpu[index];
    if (!prev) return;
    const idle = cpu.times.idle - prev.idle;
    const total =
      Object.values(cpu.times).reduce((sum, value) => sum + value, 0) -
      Object.values(prev).reduce((sum, value) => sum + value, 0);
    idleDelta += idle;
    totalDelta += total;
  });
  previousCpu = current.map((cpu) => cpu.times);
  if (!totalDelta) return 0;
  return Math.max(0, Math.min(100, Math.round((1 - idleDelta / totalDelta) * 100)));
}

function systemStats() {
  const total = os.totalmem();
  const free = os.freemem();
  const used = total - free;
  const memory = process.memoryUsage();
  return {
    cpu: cpuUsage(),
    memUsed: used,
    memTotal: total,
    memPercent: percent(used, total),
    memFree: free,
    uptime: os.uptime(),
    appUptime: process.uptime(),
    appMem: memory.rss,
    load: os.loadavg(),
  };
}

function envInfo(config) {
  let lowIntegrity = false;
  try {
    const groups = execFileSync('whoami.exe', ['/groups'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    lowIntegrity = /S-1-16-4096/.test(groups);
  } catch {
    /* ignore */
  }
  return {
    platform: process.platform,
    arch: process.arch,
    hostname: os.hostname(),
    osVersion: `${os.type()} ${os.release()}`,
    lowIntegrity,
    versions: {
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      v8: process.versions.v8,
    },
    appVersion: app.getVersion(),
    userData: app.getPath('userData'),
    configFile: path.join(app.getPath('userData'), 'config.json'),
    bootstrap: config.getBootstrapPath(),
    totalMem: os.totalmem(),
  };
}

function registerIpc(ctx) {
  const { config, services, terminals, embedded, logger, getWindow } = ctx;

  const win = () => getWindow();

  ipcMain.handle('app:bootstrap', async () => {
    const state = await services.refresh(true);
    const bounds = win()?.getBounds();
    return {
      config: config.publicConfig(),
      services: state.services,
      terminals: terminals.snapshot(),
      embedded: embedded.snapshot(),
      stats: systemStats(),
      env: envInfo(config),
      window: {
        maximized: Boolean(win()?.isMaximized()),
        bounds,
      },
    };
  });

  ipcMain.handle('app:quit', () => {
    app.quit();
    return { ok: true };
  });

  ipcMain.handle('window:minimize', () => {
    win()?.minimize();
    return { ok: true };
  });

  ipcMain.handle('window:toggle-maximize', () => {
    const target = win();
    if (!target) return { ok: false };
    if (target.isMaximized()) target.unmaximize();
    else target.maximize();
    return { ok: true, maximized: target.isMaximized() };
  });

  ipcMain.handle('window:close', () => {
    win()?.close();
    return { ok: true };
  });

  ipcMain.handle('service:start', async (_event, id) => {
    const result = await services.start(id);
    if (!result.ok) logger.warn('service start failed', id, result.error);
    return result;
  });

  ipcMain.handle('service:stop', async (_event, id) => {
    const result = await services.stop(id);
    if (!result.ok) logger.warn('service stop failed', id, result.error);
    return result;
  });

  ipcMain.handle('service:restart', async (_event, id) => services.restart(id));
  ipcMain.handle('service:start-all', async () => services.startAll());
  ipcMain.handle('service:status', async () => services.refresh(true));
  ipcMain.handle('service:check-env', async () => services.checkEnvironment());

  ipcMain.handle('terminal:start', async (_event, id) => {
    const result = terminals.start(id);
    services.refresh(true).catch(() => {});
    return result;
  });
  ipcMain.handle('terminal:stop', async (_event, id) => {
    const result = await terminals.stop(id);
    services.refresh(true).catch(() => {});
    return result;
  });
  ipcMain.handle('terminal:restart', async (_event, id) => {
    const result = await terminals.restart(id);
    services.refresh(true).catch(() => {});
    return result;
  });
  ipcMain.handle('terminal:write', (_event, id, data) => ({
    ok: terminals.write(id, data),
  }));
  ipcMain.handle('terminal:resize', (_event, id, cols, rows) => ({
    ok: terminals.resize(id, cols, rows),
  }));
  ipcMain.handle('terminal:clear', (_event, id) => {
    terminals.clear(id);
    return { ok: true };
  });
  ipcMain.handle('terminal:buffer', (_event, id) => ({
    data: terminals.buffer(id),
  }));
  ipcMain.handle('terminal:snapshot', () => terminals.snapshot());

  ipcMain.handle('embedded:activate', (_event, id) => embedded.activate(id));
  ipcMain.handle('embedded:deactivate', () => embedded.deactivate());
  ipcMain.handle('embedded:set-bounds', (_event, bounds) => embedded.setBounds(bounds));
  ipcMain.handle('embedded:reload', (_event, id) => embedded.reload(id));
  ipcMain.handle('embedded:home', (_event, id) => embedded.home(id));
  ipcMain.handle('embedded:back', (_event, id) => embedded.back(id));
  ipcMain.handle('embedded:forward', (_event, id) => embedded.forward(id));
  ipcMain.handle('embedded:zoom', (_event, id, delta) => embedded.zoom(id, delta));
  ipcMain.handle('embedded:open-external', (_event, id) => embedded.openExternal(id));
  ipcMain.handle('embedded:devtools', (_event, id) => embedded.devtools(id));

  ipcMain.handle('config:get', () => config.publicConfig());
  ipcMain.handle('config:save', async (_event, patch) => {
    if (!patch || typeof patch !== 'object') return { ok: false, error: '无效配置' };
    config.update(patch);
    config.ensureBootstrap();
    services.refresh(true).catch(() => {});
    const payload = config.publicConfig();
    win()?.webContents.send('config:changed', payload);
    return { ok: true, config: payload };
  });
  ipcMain.handle('config:reset', async () => {
    config.reset();
    config.ensureBootstrap();
    services.refresh(true).catch(() => {});
    const payload = config.publicConfig();
    win()?.webContents.send('config:changed', payload);
    return { ok: true, config: payload };
  });
  ipcMain.handle('config:open-folder', () => {
    shell.openPath(app.getPath('userData'));
    return { ok: true };
  });

  ipcMain.handle('system:stats', () => systemStats());

  ipcMain.handle('ui:open-external', (_event, url) => {
    try {
      const parsed = new URL(String(url));
      if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
        return { ok: false, error: '仅允许打开 http/https/mailto 链接' };
      }
      shell.openExternal(String(url));
      return { ok: true };
    } catch {
      return { ok: false, error: '无效链接' };
    }
  });

  ipcMain.handle('ui:open-path', async (_event, target) => {
    if (typeof target !== 'string' || !target) return { ok: false };
    const error = await shell.openPath(target);
    return { ok: !error, error };
  });

  ipcMain.handle('ui:show-item', (_event, target) => {
    if (typeof target === 'string' && isFile(target)) {
      shell.showItemInFolder(target);
      return { ok: true };
    }
    return { ok: false };
  });

  ipcMain.handle('ui:pick-file', async (_event, options = {}) => {
    const target = win();
    const result = await dialog.showOpenDialog(target, {
      title: options.title || '选择文件',
      properties: [options.directory ? 'openDirectory' : 'openFile'],
      filters: options.filters || undefined,
      defaultPath: options.defaultPath || undefined,
    });
    if (result.canceled || !result.filePaths.length) return { ok: false, path: null };
    return { ok: true, path: result.filePaths[0] };
  });

  ipcMain.handle('ui:confirm', async (_event, options = {}) => {
    const target = win();
    const result = await dialog.showMessageBox(target, {
      type: options.type || 'question',
      title: options.title || '请确认',
      message: options.message || '确认执行此操作？',
      detail: options.detail || '',
      buttons: options.buttons || ['取消', '确定'],
      defaultId: typeof options.defaultId === 'number' ? options.defaultId : 1,
      cancelId: typeof options.cancelId === 'number' ? options.cancelId : 0,
      noLink: true,
    });
    return { ok: true, response: result.response };
  });
}

module.exports = { registerIpc, systemStats, envInfo };
