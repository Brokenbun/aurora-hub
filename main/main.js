'use strict';

const path = require('path');
const fs = require('fs');
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  nativeImage,
  screen,
  shell,
} = require('electron');

const { ConfigStore } = require('./config');
const { Logger } = require('./logger');
const { TerminalManager } = require('./terminals');
const { ServiceManager } = require('./services');
const { EmbeddedManager } = require('./embedded');
const { registerIpc } = require('./ipc');
const { ensureDir } = require('./utils');

const APP_NAME = '星枢 Aurora Hub';
const STARTUP_PAGE = (() => {
  const arg = process.argv.find((item) => item.startsWith('--page='));
  return arg ? arg.slice('--page='.length) : '';
})();
const STARTUP_TAB = (() => {
  const arg = process.argv.find((item) => item.startsWith('--tab='));
  return arg ? arg.slice('--tab='.length) : '';
})();
const DEV_MODE = process.argv.includes('--dev');

// Keep the profile in ASCII so Python/child tools never trip over Chinese paths.
app.setName('Aurora Hub');

function canWriteDirectory(target) {
  try {
    fs.mkdirSync(target, { recursive: true });
    const probe = path.join(target, '.write-probe');
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

const cliUserData = app.commandLine.getSwitchValue('user-data-dir');
const portableData = app.isPackaged
  ? path.join(path.dirname(process.execPath), 'data')
  : path.join(app.getPath('appData'), 'AuroraHub-Dev');
const fallbackData = path.join(app.getPath('appData'), 'AuroraHub');
const tempData = path.join(app.getPath('temp'), 'AuroraHub');
const candidates = [
  process.env.AURORA_USER_DATA,
  cliUserData,
  portableData,
  fallbackData,
  tempData,
].filter(Boolean);
let userDataPath = null;
for (const candidate of candidates) {
  if (canWriteDirectory(candidate)) {
    userDataPath = candidate;
    break;
  }
}
if (!userDataPath) {
  throw new Error('无法创建可写的用户数据目录');
}
// app.setPath throws when the target directory does not exist yet.
fs.mkdirSync(userDataPath, { recursive: true });
app.setPath('userData', userDataPath);

const userData = app.getPath('userData');
ensureDir(userData);
const logger = new Logger(userData);
const config = new ConfigStore(userData);
config.ensureBootstrap();

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow = null;
let tray = null;
let services = null;
let terminals = null;
let embedded = null;
let quitting = false;
let cleanupStarted = false;
let saveBoundsTimer = null;
let statusRefreshTimer = null;

function chromeUserAgent() {
  const chrome = process.versions.chrome || '152.0.0.0';
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}
app.userAgentFallback = chromeUserAgent();
app.setAppUserModelId('AuroraHub.ControlCenter');

app.on('session-created', (session) => {
  session.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(
      ['clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'notifications'].includes(
        permission
      )
    );
  });
});

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

function getInitialBounds() {
  const cfg = config.get();
  const saved = cfg.window || {};
  const primary = screen.getPrimaryDisplay().workArea;
  const maxWidth = Math.max(900, primary.width - 24);
  const maxHeight = Math.max(620, primary.height - 24);
  const width = Math.min(maxWidth, Math.max(1120, Number(saved.width) || 1460));
  const height = Math.min(maxHeight, Math.max(700, Number(saved.height) || 920));

  if (Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    const point = { x: saved.x + width / 2, y: saved.y + height / 2 };
    const area = screen.getDisplayNearestPoint(point).workArea;
    const x = Math.min(Math.max(saved.x, area.x), area.x + area.width - width);
    const y = Math.min(Math.max(saved.y, area.y), area.y + area.height - height);
    return { width, height, x: Math.round(x), y: Math.round(y) };
  }

  return {
    width,
    height,
    x: Math.round(primary.x + (primary.width - width) / 2),
    y: Math.round(primary.y + (primary.height - height) / 2),
  };
}

function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const bounds = mainWindow.getNormalBounds ? mainWindow.getNormalBounds() : mainWindow.getBounds();
  config.update({
    window: {
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      maximized: mainWindow.isMaximized(),
    },
  });
}

function scheduleSaveWindow() {
  clearTimeout(saveBoundsTimer);
  saveBoundsTimer = setTimeout(saveWindowState, 600);
}

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function sendToast(message, type = 'info') {
  send('toast', { message, type, at: Date.now() });
}

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function hideWindow() {
  if (mainWindow) mainWindow.hide();
}

function buildTray(statuses) {
  if (!tray) return;
  const list = ['gscore', 'nonebot'];
  const online = list.filter((id) => statuses?.[id]?.phase === 'running').length;
  const template = [
    { label: `${APP_NAME}  ·  ${online}/2 在线`, enabled: false },
    { type: 'separator' },
    { label: '显示主界面', click: showWindow },
    { type: 'separator' },
    {
      label: '启动核心服务',
      click: async () => {
        if (!services) return;
        const result = await services.startAll();
        const failed = Object.entries(result).filter(([, value]) => !value.ok);
        sendToast(
          failed.length
            ? `部分服务启动失败：${failed.map(([id]) => id).join(', ')}`
            : '核心服务已启动',
          failed.length ? 'error' : 'success'
        );
      },
    },
    { label: '启动 GsCore', click: () => services?.start('gscore') },
    { label: '启动 NoneBot', click: () => services?.start('nonebot') },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        quitting = true;
        app.quit();
      },
    },
  ];
  tray.setToolTip(`${APP_NAME} · ${online}/2 在线`);
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

function createTray() {
  if (config.get().behavior.tray === false) return;
  const iconPath = path.join(__dirname, '..', 'renderer', 'assets', 'tray.png');
  if (!fs.existsSync(iconPath)) return;
  let image = nativeImage.createFromPath(iconPath);
  if (image.isEmpty()) return;
  image = image.resize({ width: 16, height: 16 });
  tray = new Tray(image);
  tray.setToolTip(APP_NAME);
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
  buildTray(null);
}

function createWindow() {
  const bounds = getInitialBounds();
  const iconPath = path.join(__dirname, '..', 'renderer', 'assets', 'icon.png');
  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: 1120,
    minHeight: 700,
    frame: false,
    show: false,
    title: APP_NAME,
    backgroundColor: '#070b12',
    hasShadow: true,
    roundedCorners: true,
    thickFrame: true,
    autoHideMenuBar: true,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
      devTools: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), {
    query: { page: STARTUP_PAGE, tab: STARTUP_TAB },
  });

  mainWindow.once('ready-to-show', () => {
    if (config.get().window?.maximized) mainWindow.maximize();
    mainWindow.show();
    if (DEV_MODE) mainWindow.webContents.openDevTools({ mode: 'detach' });
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (['http:', 'https:'].includes(parsed.protocol)) shell.openExternal(url);
    } catch {
      /* ignore */
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });

  mainWindow.on('maximize', () => {
    send('window:maximized', true);
    scheduleSaveWindow();
  });
  mainWindow.on('unmaximize', () => {
    send('window:maximized', false);
    scheduleSaveWindow();
  });
  mainWindow.on('resize', () => {
    embedded?.onResize();
    scheduleSaveWindow();
  });
  mainWindow.on('move', scheduleSaveWindow);

  mainWindow.on('close', (event) => {
    saveWindowState();
    if (!quitting && config.get().behavior.closeToTray && tray) {
      event.preventDefault();
      hideWindow();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function scheduleStatusRefresh() {
  clearTimeout(statusRefreshTimer);
  statusRefreshTimer = setTimeout(() => {
    services?.refresh(true).catch(() => {});
  }, 260);
}

function boot() {
  if (!gotLock) return;
  Menu.setApplicationMenu(null);
  createWindow();

  terminals = new TerminalManager({
    config,
    logger,
    onData: (id, data) => send('terminal:data', { id, data }),
    onState: (id, state) => {
      send('terminal:state', { id, state });
      scheduleStatusRefresh();
    },
  });

  services = new ServiceManager({
    config,
    terminals,
    logger,
    onUpdate: ({ services: statuses }) => {
      send('status:update', { services: statuses });
      buildTray(statuses);
    },
  });

  embedded = new EmbeddedManager({
    window: mainWindow,
    config,
    logger,
    onState: (_id, snapshot) => send('embedded:state', snapshot),
  });

  registerIpc({
    config,
    services,
    terminals,
    embedded,
    logger,
    getWindow: () => mainWindow,
  });

  createTray();
  services.startPolling();

  logger.info('booted', {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    userData,
  });

  const auto = config.get().autoStart;
  if (auto.gscore || auto.nonebot) {
    setTimeout(async () => {
      if (auto.gscore) await services.start('gscore');
      if (auto.nonebot) await services.start('nonebot');
    }, 1400);
  }
}

app.on('before-quit', (event) => {
  if (cleanupStarted) return;
  event.preventDefault();
  cleanupAndQuit();
});

async function cleanupAndQuit() {
  if (cleanupStarted) return;
  cleanupStarted = true;
  try {
    saveWindowState();
  } catch {
    /* ignore */
  }
  try {
    if (config.get().behavior.stopTerminalsOnExit) {
      await terminals?.stopAll();
    }
  } catch (error) {
    logger.warn('stop terminals failed', error?.message);
  }
  try {
    embedded?.destroy();
  } catch {
    /* ignore */
  }
  quitting = true;
  app.quit();
}

app.on('window-all-closed', () => {
  if (!config.get().behavior.closeToTray || !tray) app.quit();
});

app.on('second-instance', () => {
  showWindow();
});

app.on('activate', () => {
  if (!mainWindow) createWindow();
  else showWindow();
});

process.on('uncaughtException', (error) => {
  logger.error('uncaught exception', error);
});

process.on('unhandledRejection', (reason) => {
  logger.error('unhandled rejection', reason);
});

if (gotLock) {
  app.whenReady().then(boot).catch((error) => {
    logger.error('failed to boot', error);
    app.quit();
  });
}
