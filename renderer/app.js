'use strict';

(() => {
  // ---------------------------------------------------------------- helpers

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const icon = (name, cls = '') =>
    `<svg class="icon ${cls}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;

  const esc = (value) =>
    String(value ?? '').replace(/[&<>"']/g, (char) => {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char];
    });

  const stripAnsi = (value) =>
    String(value || '')
      .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '')
      // eslint-disable-next-line no-control-regex
      .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

  function formatBytes(bytes, digits = 1) {
    if (!bytes) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = Number(bytes);
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
      value /= 1024;
      index += 1;
    }
    return `${value.toFixed(index === 0 ? 0 : digits)} ${units[index]}`;
  }

  function formatUptime(seconds) {
    const total = Math.max(0, Number(seconds) || 0);
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    if (days > 0) return `${days} 天 ${hours} 小时`;
    if (hours > 0) return `${hours} 小时 ${minutes} 分`;
    return `${minutes} 分钟`;
  }

  function timeGreeting() {
    const hour = new Date().getHours();
    if (hour < 5) return '夜深了';
    if (hour < 11) return '早上好';
    if (hour < 14) return '中午好';
    if (hour < 18) return '下午好';
    return '晚上好';
  }

  function debounce(fn, wait = 120) {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), wait);
    };
  }

  // ---------------------------------------------------------------- metadata

  const NAV = [
    { id: 'dashboard', label: '总览', icon: 'grid', desc: '服务矩阵与实时状态' },
    { id: 'gscore', label: 'GsCore', icon: 'sparkles', desc: '早柚核心 · Web 控制台', service: 'gscore' },
    { id: 'nonebot', label: 'NoneBot', icon: 'bot', desc: '机器人运行时与终端', service: 'nonebot' },
    { id: 'terminal', label: '双终端', icon: 'terminal', desc: 'GsCore / NoneBot ConPTY' },
    { id: 'settings', label: '设置', icon: 'settings', desc: '路径、端口与行为' },
  ];

  const SERVICE_META = {
    gscore: {
      name: 'GsCore',
      desc: '早柚核心 · Web 控制台',
      icon: 'sparkles',
      tone: 'gscore',
      portKey: 'gscore',
    },
    nonebot: {
      name: 'NoneBot',
      desc: '机器人运行时',
      icon: 'bot',
      tone: 'nonebot',
      portKey: 'nonebot',
    },
  };

  const TERMINAL_LABELS = { gscore: 'GsCore', nonebot: 'NoneBot' };

  const state = {
    config: null,
    env: null,
    stats: {},
    services: {},
    terminals: {},
    embedded: {},
    route: 'dashboard',
    terminalTab: 'gscore',
    miniTab: 'gscore',
    logs: { gscore: '', nonebot: '' },
    terms: [],
    cleanup: [],
    activeEmbedded: null,
    online: 0,
    initialized: false,
    max: false,
    lowIntegrity: false,
    logRefreshTimer: null,
  };

  const page = $('#page');
  const nav = $('#nav');
  const boot = $('#boot');
  const toastHost = $('#toasts');

  // ---------------------------------------------------------------- status

  function phaseLabel(phase) {
    if (phase === 'running') return '运行中';
    if (phase === 'starting') return '启动中';
    if (phase === 'error') return '异常';
    if (phase === 'warning') return '警告';
    return '未运行';
  }

  function phaseClass(phase) {
    if (phase === 'running') return 'running';
    if (phase === 'starting') return 'starting';
    if (phase === 'error') return 'error';
    if (phase === 'warning') return 'warning';
    return 'stopped';
  }

  function pill(phase, label) {
    return `<span class="pill ${phaseClass(phase)}"><i class="dot"></i>${esc(label || phaseLabel(phase))}</span>`;
  }

  function onlineCount() {
    return ['gscore', 'nonebot'].filter((id) => state.services[id]?.phase === 'running')
      .length;
  }

  function serviceOf(id) {
    return state.services[id] || { phase: 'stopped', detail: '未知状态' };
  }

  // ---------------------------------------------------------------- toasts

  function toast(message, type = 'info') {
    if (!toastHost) return;
    const iconName =
      type === 'success' ? 'check' : type === 'error' ? 'alert' : type === 'warn' ? 'alert' : 'info';
    const element = document.createElement('div');
    element.className = `toast ${type}`;
    element.innerHTML = `${icon(iconName)}<span>${esc(message)}</span>`;
    toastHost.appendChild(element);
    while (toastHost.children.length > 4) toastHost.firstElementChild.remove();
    setTimeout(() => {
      element.classList.add('out');
      setTimeout(() => element.remove(), 320);
    }, 3600);
  }

  async function confirmAction(options) {
    const result = await window.aurora.ui.confirm({
      type: options.type || 'question',
      title: options.title || '请确认',
      message: options.message || '确认执行此操作？',
      detail: options.detail || '',
      buttons: options.buttons || ['取消', '确定'],
      defaultId: options.danger ? 0 : 1,
      cancelId: 0,
    });
    return result.response === 1;
  }

  async function withBusy(button, fn) {
    if (!button || button.dataset.busy === '1') return;
    button.dataset.busy = '1';
    button.disabled = true;
    button.classList.add('loading');
    try {
      await fn();
    } finally {
      if (button.isConnected) {
        button.disabled = false;
        button.classList.remove('loading');
        delete button.dataset.busy;
      }
    }
  }

  // ---------------------------------------------------------------- navigation

  function currentRoute() {
    const hash = location.hash.replace(/^#\/?/, '');
    const parts = hash.split('/').filter(Boolean);
    let route = parts[0] || 'dashboard';
    if (!NAV.some((item) => item.id === route)) route = 'dashboard';
    return { route };
  }

  function navigate(route) {
    const next = `#/${route}`;
    if (location.hash === next) {
      render();
      return;
    }
    location.hash = next;
  }

  function buildNav() {
    nav.innerHTML = NAV.map((item) => {
      const status = item.service
        ? `<span class="nav-status" data-nav-status="${item.service}"></span>`
        : '';
      return `<button class="nav-item${item.id === 'settings' ? ' nav-settings' : ''}" data-nav="${item.id}" title="${esc(item.label)}">
        ${icon(item.icon)}
        <span class="nav-label">${esc(item.label)}</span>
        ${status}
      </button>`;
    }).join('');
  }

  function setActiveNav(route) {
    $$('.nav-item', nav).forEach((item) => {
      item.classList.toggle('active', item.dataset.nav === route);
    });
    const meta = NAV.find((item) => item.id === route) || NAV[0];
    $('#crumb').textContent = meta.label;
    document.title = `${meta.label} · 星枢 Aurora Hub`;
  }

  // ---------------------------------------------------------------- shell

  function updateShell() {
    const online = onlineCount();
    state.online = online;
    const pct = Math.round((online / 2) * 100);
    const miniDot = $('#mini-dot');
    if (miniDot) miniDot.className = `dot ${online > 0 ? 'on' : ''}`;
    const miniText = $('#mini-text');
    if (miniText) miniText.textContent = online > 0 ? '控制中枢在线' : '等待服务启动';
    const miniBar = $('#mini-bar');
    if (miniBar) miniBar.style.width = `${pct}%`;
    const miniSub = $('#mini-sub');
    if (miniSub) miniSub.textContent = `${online} / 2 服务在线`;
    const hint = $('#titlebar-hint');
    if (hint) hint.textContent = `AURORA · ${online}/2 ONLINE`;

    for (const item of NAV) {
      if (!item.service) continue;
      const node = $(`[data-nav-status="${item.service}"]`);
      if (!node) continue;
      const phase = state.services[item.service]?.phase;
      node.className = `nav-status${
        phase === 'running' ? ' on' : phase === 'starting' || phase === 'error' ? ' warn' : ''
      }`;
    }
  }

  function updateMaxIcon(maximized) {
    state.max = Boolean(maximized);
    const button = $('#win-max');
    if (!button) return;
    button.innerHTML = `<svg viewBox="0 0 24 24"><use href="#i-${state.max ? 'restore' : 'max'}"></use></svg>`;
    button.setAttribute('title', state.max ? '还原' : '最大化');
  }

  // ---------------------------------------------------------------- route

  function runCleanup() {
    for (const fn of state.cleanup.splice(0)) {
      try {
        fn();
      } catch {
        /* ignore */
      }
    }
    state.terms = [];
  }

  function addCleanup(fn) {
    state.cleanup.push(fn);
  }

  function render() {
    if (!state.initialized) return;
    const { route } = currentRoute();
    state.route = route;

    runCleanup();
    state.activeEmbedded = null;
    window.aurora.embedded.deactivate().catch(() => {});

    page.className = 'page';
    setActiveNav(route);

    let html = '';
    switch (route) {
      case 'gscore':
        html = renderGscorePage();
        page.className = 'page web-page';
        break;
      case 'nonebot':
        html = renderNonebotPage();
        page.className = 'page term-page';
        break;
      case 'terminal':
        html = renderTerminalPage();
        page.className = 'page term-page';
        break;
      case 'settings':
        html = renderSettingsPage();
        break;
      default:
        html = renderDashboard();
    }

    page.innerHTML = html;
    page.scrollTop = 0;
    afterRender(route);
  }

  function afterRender(route) {
    updateShell();
    updateServiceBindings();
    updateTerminalBindings();
    updateEmbeddedControls();
    updateStatsUI();

    requestAnimationFrame(() => {
      mountRoute(route);
      setTimeout(() => {
        fitAllTerms();
        updateSlotBounds();
        if (isWebRoute()) syncEmbedded();
        renderStartupLog();
      }, 60);
    });
  }

  function mountRoute(route) {
    if (route === 'dashboard') {
      renderMiniLog();
      return;
    }
    if (route === 'terminal') {
      mountTerminal($('#term-host-' + state.terminalTab), state.terminalTab);
      return;
    }
    if (route === 'nonebot') {
      mountTerminal($('#term-host-nonebot-page'), 'nonebot');
      return;
    }
    if (isWebRoute()) {
      const slot = $('#view-slot');
      if (!slot) return;
      const observer = new ResizeObserver(() => updateSlotBounds());
      observer.observe(slot);
      addCleanup(() => observer.disconnect());
      const resizeHandler = debounce(() => updateSlotBounds(), 80);
      window.addEventListener('resize', resizeHandler);
      addCleanup(() => window.removeEventListener('resize', resizeHandler));
      setTimeout(() => updateSlotBounds(), 30);
    }
  }

  function isWebRoute() {
    return state.route === 'gscore';
  }

  function embeddedIdForRoute() {
    return state.route === 'gscore' ? 'gscore' : null;
  }

  function updateSlotBounds() {
    const id = embeddedIdForRoute();
    if (!id) return;
    const slot = $('#view-slot');
    if (!slot || !slot.isConnected) return;
    const rect = slot.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return;
    window.aurora.embedded
      .setBounds({ x: rect.x, y: rect.y, width: rect.width, height: rect.height })
      .catch(() => {});
  }

  function syncEmbedded() {
    const id = embeddedIdForRoute();
    if (!id) return;
    const ready = state.services.gscore?.phase === 'running';
    if (!ready) {
      if (state.activeEmbedded) {
        state.activeEmbedded = null;
        window.aurora.embedded.deactivate().catch(() => {});
      }
      return;
    }
    const slot = $('#view-slot');
    if (!slot || !slot.isConnected) return;
    const rect = slot.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return;
    window.aurora.embedded
      .setBounds({ x: rect.x, y: rect.y, width: rect.width, height: rect.height })
      .then(() => {
        if (state.activeEmbedded !== id) {
          state.activeEmbedded = id;
          return window.aurora.embedded.activate(id);
        }
        return null;
      })
      .catch(() => {});
  }

  // ---------------------------------------------------------------- dashboard

  function serviceCard(id) {
    const meta = SERVICE_META[id];
    const svc = serviceOf(id);
    const port = meta.portKey && state.config ? state.config.ports[meta.portKey] : null;
    const metaBits = [];
    if (port) metaBits.push(`:${port}`);
    if (svc.pid) metaBits.push(`PID ${svc.pid}`);
    const running = ['running', 'starting'].includes(svc.phase);
    const openLabel = id === 'nonebot' ? '终端' : '打开';
    return `<article class="service-card" data-tone="${meta.tone}" data-service-card="${id}">
      <div class="svc-top">
        <div class="svc-icon">${icon(meta.icon)}</div>
        <div class="svc-title">
          <h3>${esc(meta.name)}</h3>
          <p>${esc(meta.desc)}</p>
        </div>
        <span data-svc-pill="${id}">${pill(svc.phase)}</span>
      </div>
      <div class="svc-detail" data-svc-detail="${id}">${esc(svc.detail || '')}</div>
      <div class="svc-foot">
        <div class="svc-meta">${esc(metaBits.join('  ·  '))}</div>
        <div class="svc-actions">
          <button class="btn sm danger" data-action="stop-service" data-id="${id}" data-svc-stop="${id}" ${running ? '' : 'hidden'}>${icon('stop')}停止</button>
          <button class="btn sm primary" data-action="start-service" data-id="${id}" data-svc-start="${id}" ${running ? 'hidden' : ''}>${icon('play')}启动</button>
          <button class="btn sm ghost" data-action="open-service" data-id="${id}">${icon('arrow-up-right')}${openLabel}</button>
        </div>
      </div>
    </article>`;
  }

  function renderDashboard() {
    const online = onlineCount();
    const pct = Math.round((online / 2) * 100);
    const cpu = state.stats.cpu || 0;
    const mem = state.stats.memPercent || 0;
    const totalMem = state.stats.memTotal || 0;
    const usedMem = state.stats.memUsed || 0;
    const uptime = state.stats.uptime || 0;
    const version = state.env?.versions || {};
    return `
      <header class="page-head">
        <div>
          <div class="eyebrow">CONTROL PLANE</div>
          <h1>${timeGreeting()}，这里是星枢</h1>
          <div class="sub">统一查看 GsCore 与 NoneBot 的运行状态、启动日志与终端。</div>
        </div>
        <div class="page-actions">
          <button class="btn" data-action="refresh-status">${icon('refresh')}刷新状态</button>
          <button class="btn primary" data-action="start-all">${icon('zap')}启动核心服务</button>
        </div>
      </header>

      <section class="hero">
        <div class="hero-copy">
          <div class="eyebrow"><span class="dot ${online ? 'on' : ''}"></span> AURORA CONTROL · ${online} / 2 ONLINE</div>
          <h2>把 GsCore 的 <span class="grad">Web 控制台</span><br />与 NoneBot 终端收进同一个驾驶舱。</h2>
          <p>按你的流程在 cmd 中进入 gsuid_core 并执行 uv run core；等待 8765 的 Web 控制台真正响应后自动嵌入。NoneBot 使用真实 ConPTY，可直接交互。</p>
          <div class="hero-actions">
            <button class="btn primary" data-action="open-service" data-id="gscore">${icon('sparkles')}打开 GsCore</button>
            <button class="btn" data-action="open-service" data-id="nonebot">${icon('bot')}打开 NoneBot</button>
            <button class="btn ghost" data-action="goto" data-route="terminal">${icon('terminal')}进入双终端</button>
          </div>
          <div class="hero-meta">
            <span class="chip">${icon('shield')}<strong>本地</strong> 仅监听 127.0.0.1</span>
            <span class="chip">${icon('activity')}自动探测</span>
            <span class="chip">${icon('terminal')}ConPTY</span>
          </div>
        </div>
        <div class="hero-visual">
          <div class="orbit"></div>
          <div class="hero-ring" style="--p:${pct}">
            <div class="hero-ring-core">
              <strong id="hero-online">${online}</strong>
              <span>of 2 online</span>
            </div>
          </div>
          <div class="hero-chips">
            <span class="chip">${icon('cpu')}CPU <strong>${cpu}%</strong></span>
            <span class="chip">${icon('memory')}RAM <strong>${mem}%</strong></span>
          </div>
        </div>
      </section>

      <div class="stat-grid">
        <div class="stat-card">
          <div class="stat-top"><span>CPU 负载</span>${icon('cpu')}</div>
          <div class="stat-value" id="stat-cpu">${cpu}<small>%</small></div>
          <div class="meter"><i id="stat-cpu-bar" style="width:${cpu}%"></i></div>
          <div class="stat-foot">系统实时采样 · ${state.env?.osVersion || ''}</div>
        </div>
        <div class="stat-card">
          <div class="stat-top"><span>内存占用</span>${icon('memory')}</div>
          <div class="stat-value" id="stat-mem">${mem}<small>%</small></div>
          <div class="meter alt"><i id="stat-mem-bar" style="width:${mem}%"></i></div>
          <div class="stat-foot" id="stat-mem-foot">${formatBytes(usedMem)} / ${formatBytes(totalMem)}</div>
        </div>
        <div class="stat-card">
          <div class="stat-top"><span>系统运行时长</span>${icon('clock')}</div>
          <div class="stat-value" id="stat-uptime" style="font-size:21px">${formatUptime(uptime)}</div>
          <div class="stat-foot">星枢启动后持续守护服务状态</div>
          <div class="stat-foot mono" style="margin-top:3px">Electron ${esc(version.electron || '')} · Chrome ${esc(String(version.chrome || '').split('.')[0])}</div>
        </div>
      </div>

      <section class="section">
        <div class="section-head">
          <div>
            <div class="section-title">${icon('layers')}服务矩阵</div>
            <div class="section-sub">启动、停止与进入两个子系统的控制入口</div>
          </div>
          <span class="pill ${online === 2 ? 'running' : 'info'}"><i class="dot"></i>${online} / 2 在线</span>
        </div>
        <div class="service-grid">
          ${serviceCard('gscore')}
          ${serviceCard('nonebot')}
        </div>
      </section>

      <div class="dash-grid section">
        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">${icon('activity')}实时输出</div>
            <div class="seg">
              <button data-action="minitab" data-minitab="gscore" class="${state.miniTab === 'gscore' ? 'active' : ''}">GsCore</button>
              <button data-action="minitab" data-minitab="nonebot" class="${state.miniTab === 'nonebot' ? 'active' : ''}">NoneBot</button>
            </div>
          </div>
          <div class="mini-term" id="mini-log"></div>
          <div class="help-line">仅展示最近输出；完整交互请进入 <button class="btn sm ghost" data-action="goto" data-route="terminal" style="height:22px;padding:0 6px">双终端</button></div>
        </div>
        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">${icon('zap')}快捷入口</div>
            <span class="pill info"><i class="dot"></i>常用</span>
          </div>
          <div class="quick-list">
            ${quickItem('sparkles', 'GsCore 控制台', '启动日志与 Web 控制台', 'goto', 'gscore')}
            ${quickItem('bot', 'NoneBot 终端', '运行状态与完整日志', 'goto', 'nonebot')}
            ${quickItem('terminal', '双终端', 'GsCore / NoneBot', 'goto', 'terminal')}
            ${quickItem('settings', '设置', '路径、端口与行为', 'goto', 'settings')}
          </div>
        </div>
      </div>

      <div class="section" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
        <div class="hero-meta" style="margin:0">
          <span class="chip">${icon('monitor')}${esc(state.env?.hostname || '')}</span>
          <span class="chip">${icon('server')}${esc(state.env?.osVersion || '')}</span>
          <span class="chip">${icon('shield')}配置目录 <strong>${esc(state.env?.userData || '')}</strong></span>
        </div>
        <span class="section-sub">v${esc(state.env?.appVersion || '1.0.0')} · 星枢 Aurora Hub</span>
      </div>`;
  }

  function quickItem(iconName, title, sub, action, route) {
    return `<button class="quick-item" data-action="${action}" data-route="${route}">
      <span class="qicon">${icon(iconName)}</span>
      <span class="qtext"><strong>${title}</strong><span>${sub}</span></span>
      ${icon('chevron-right')}
    </button>`;
  }

  function renderMiniLog() {
    const host = $('#mini-log');
    if (!host) return;
    const id = state.miniTab;
    const text = stripAnsi(state.logs[id] || '');
    const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
    const tail = lines.slice(-16).join('\n');
    host.textContent = tail || '尚无输出。启动服务后，终端内容会实时同步到这里。';
    host.classList.toggle('empty', !tail);
    host.scrollTop = host.scrollHeight;
  }

  function scheduleMiniLog() {
    if (state.route !== 'dashboard') return;
    clearTimeout(state.logRefreshTimer);
    state.logRefreshTimer = setTimeout(renderMiniLog, 350);
  }

  function setMiniTab(id) {
    state.miniTab = id === 'nonebot' ? 'nonebot' : 'gscore';
    $$('[data-minitab]').forEach((button) => {
      button.classList.toggle('active', button.dataset.minitab === state.miniTab);
    });
    if (state.route === 'dashboard') renderMiniLog();
  }

  // ---------------------------------------------------------------- web / GsCore

  function webActions(id) {
    return `<button class="btn sm" data-action="reload-embedded" data-id="${id}" title="刷新页面">${icon('refresh')}刷新</button>
      <button class="btn sm ghost icon-only" data-action="external-embedded" data-id="${id}" title="在系统浏览器中打开">${icon('external')}</button>
      <button class="btn sm ghost icon-only" data-action="devtools-embedded" data-id="${id}" title="开发者工具">${icon('monitor')}</button>`;
  }

  function webToolbar(id, url) {
    return `<div class="web-toolbar">
      <button class="btn ghost icon-only" data-action="back-embedded" data-id="${id}" data-embed-back title="后退">${icon('chevron-left')}</button>
      <button class="btn ghost icon-only" data-action="forward-embedded" data-id="${id}" data-embed-forward title="前进">${icon('chevron-right')}</button>
      <div class="url-pill">${icon('link')}<span id="embedded-url">${esc(url || '')}</span></div>
      <button class="btn ghost icon-only" data-action="home-embedded" data-id="${id}" title="回到起始页">${icon('power')}</button>
      <button class="btn ghost icon-only" data-action="zoom-out" data-id="${id}" title="缩小">−</button>
      <button class="btn ghost icon-only" data-action="zoom-in" data-id="${id}" title="放大">＋</button>
      <div class="web-progress" id="web-progress"><i></i></div>
    </div>`;
  }

  function placeholder(id, { title, text, actions, loading, error, foot, wide, log }) {
    return `<div class="view-placeholder" id="view-placeholder">
      <div class="placeholder-card${wide ? ' wide' : ''}">
        <div class="placeholder-icon">${icon(error ? 'shield-alert' : loading ? 'loader' : 'sparkles')}</div>
        <h3>${esc(title)}</h3>
        <p>${esc(text)}</p>
        ${log ? `<pre class="startup-log" id="startup-log">${esc(log)}</pre>` : ''}
        ${actions ? `<div class="placeholder-actions">${actions}</div>` : ''}
        ${foot ? `<div class="placeholder-foot">${esc(foot)}</div>` : ''}
      </div>
    </div>`;
  }

  function startupLogText() {
    const lines = stripAnsi(state.logs.gscore || '')
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0);
    return lines.slice(-10).join('\n') || '等待 uv run core 输出…';
  }

  function renderStartupLog() {
    const node = $('#startup-log');
    if (node) {
      node.textContent = startupLogText();
      node.scrollTop = node.scrollHeight;
    }
  }

  function renderGscorePage() {
    const svc = serviceOf('gscore');
    const url = state.config?.urls?.gscore || '';
    const ready = svc.phase === 'running';
    const starting = svc.phase === 'starting';
    let placeholderHtml;
    if (ready) {
      placeholderHtml = placeholder('gscore', {
        title: '正在连接 GsCore 控制台',
        text: 'Web 控制台已响应，页面加载完成后会自动显示在这里。登录状态会保存在星枢的独立会话中。',
        loading: true,
        foot: url,
      });
    } else if (starting) {
      placeholderHtml = placeholder('gscore', {
        title: 'GsCore 正在启动',
        text: '已按你的流程执行：cd 到 gsuid_core，然后 uv run core。正在监控日志并等待 8765 的 Web 控制台响应，成功后自动加载页面。',
        loading: true,
        wide: true,
        log: startupLogText(),
        actions: `<button class="btn danger" data-action="stop-service" data-id="gscore">${icon('stop')}停止启动</button>
          <button class="btn" data-action="goto" data-route="terminal">${icon('terminal')}查看完整终端</button>
          <button class="btn ghost" data-action="refresh-status">${icon('refresh')}刷新状态</button>`,
        foot: url,
      });
    } else {
      const error = svc.phase === 'error' || Boolean(svc.error);
      placeholderHtml = placeholder('gscore', {
        title: error ? 'GsCore 启动异常' : 'GsCore 尚未运行',
        text: error
          ? svc.error || svc.detail || '请打开终端查看 uv run core 的输出。'
          : '启动后会按你的 cmd 流程进入 gsuid_core 并执行 uv run core；等待 8765 的 Web 控制台响应后自动进入。',
        error,
        actions: `<button class="btn primary" data-action="start-service" data-id="gscore">${icon('play')}启动 GsCore</button>
          <button class="btn" data-action="goto" data-route="terminal">${icon('terminal')}查看终端</button>
          <button class="btn ghost" data-action="goto" data-route="settings">${icon('settings')}路径设置</button>`,
        foot: url,
      });
    }

    return `
      <header class="web-head">
        <div>
          <div class="eyebrow">GSCORE · 8765</div>
          <h1>GsCore 控制台</h1>
          <div class="sub" data-svc-detail="gscore">${esc(svc.detail || '')} · ${esc(url)}</div>
        </div>
        <div class="web-actions">
          <span data-svc-pill="gscore">${pill(svc.phase)}</span>
          <button class="btn sm" data-action="goto" data-route="terminal">${icon('terminal')}终端</button>
          <button class="btn sm danger" data-action="stop-service" data-id="gscore" data-svc-stop="gscore" ${ready || starting ? '' : 'hidden'}>${icon('stop')}停止</button>
          <button class="btn sm primary" data-action="start-service" data-id="gscore" data-svc-start="gscore" ${ready || starting ? 'hidden' : ''}>${icon('play')}启动</button>
          ${webActions('gscore')}
        </div>
      </header>
      ${webToolbar('gscore', url)}
      <div class="view-slot" id="view-slot">${placeholderHtml}</div>`;
  }

  // ---------------------------------------------------------------- terminals

  const XTERM_THEME = {
    background: '#080d15',
    foreground: '#c7d2e6',
    cursor: '#5eead4',
    cursorAccent: '#080d15',
    selectionBackground: 'rgba(94, 234, 212, 0.22)',
    black: '#1c2637',
    red: '#fb7185',
    green: '#4ade80',
    yellow: '#fbbf24',
    blue: '#60a5fa',
    magenta: '#c084fc',
    cyan: '#5eead4',
    white: '#dbe6fb',
    brightBlack: '#5f6c86',
    brightRed: '#fda4af',
    brightGreen: '#86efac',
    brightYellow: '#fde68a',
    brightBlue: '#93c5fd',
    brightMagenta: '#d8b4fe',
    brightCyan: '#99f6e4',
    brightWhite: '#f8fafc',
  };

  async function mountTerminal(host, id) {
    if (!host || !window.Terminal) return null;
    if (state.terms.some((entry) => entry.host === host && !entry.disposed)) {
      fitAllTerms();
      return null;
    }
    const term = new Terminal({
      allowProposedApi: false,
      cursorBlink: true,
      cursorStyle: 'bar',
      fontFamily:
        '"Cascadia Code", "JetBrains Mono", "SFMono-Regular", Consolas, "Microsoft YaHei UI", monospace',
      fontSize: 12.5,
      fontWeight: '400',
      fontWeightBold: '600',
      lineHeight: 1.35,
      letterSpacing: 0,
      scrollback: 6000,
      smoothScrollDuration: 0,
      theme: XTERM_THEME,
      convertEol: false,
      allowTransparency: false,
      rightClickSelectsWord: false,
    });
    const fit = new window.FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open(host);

    const entry = { id, term, fit, host, disposed: false, ro: null };
    state.terms.push(entry);

    const disposeData = term.onData((data) => {
      window.aurora.terminals.write(id, data).catch(() => {});
    });

    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true;
      const ctrl = event.ctrlKey || event.metaKey;
      if (ctrl && event.shiftKey && event.key.toLowerCase() === 'c') {
        const selection = term.getSelection();
        if (selection) navigator.clipboard.writeText(selection).catch(() => {});
        return false;
      }
      if (ctrl && event.shiftKey && event.key.toLowerCase() === 'v') {
        navigator.clipboard
          .readText()
          .then((text) => term.paste(text))
          .catch(() => {});
        return false;
      }
      return true;
    });

    const ro = new ResizeObserver(() => {
      if (entry.disposed) return;
      if (host.clientWidth < 30 || host.clientHeight < 30) return;
      try {
        fit.fit();
        window.aurora.terminals.resize(id, term.cols, term.rows).catch(() => {});
      } catch {
        /* ignore */
      }
    });
    ro.observe(host);
    entry.ro = ro;

    addCleanup(() => {
      entry.disposed = true;
      try {
        disposeData.dispose();
      } catch {
        /* ignore */
      }
      try {
        ro.disconnect();
      } catch {
        /* ignore */
      }
      try {
        term.dispose();
      } catch {
        /* ignore */
      }
    });

    try {
      const result = await window.aurora.terminals.buffer(id);
      if (!entry.disposed && result?.data) term.write(result.data);
    } catch {
      /* ignore */
    }

    requestAnimationFrame(() => {
      if (entry.disposed) return;
      try {
        fit.fit();
        term.focus();
      } catch {
        /* ignore */
      }
    });
    return entry;
  }

  function fitAllTerms() {
    for (const entry of state.terms) {
      if (entry.disposed) continue;
      if (!entry.host.isConnected || entry.host.clientWidth < 30) continue;
      try {
        entry.fit.fit();
        window.aurora.terminals.resize(entry.id, entry.term.cols, entry.term.rows).catch(() => {});
      } catch {
        /* ignore */
      }
    }
  }

  function termEmpty(id, label, options = {}) {
    const term = state.terminals[id] || { state: 'idle' };
    const show = !['running', 'starting', 'stopping'].includes(term.state);
    const isError = term.state === 'error';
    const action = options.noAction
      ? ''
      : `<button class="btn primary sm" data-action="term-start" data-id="${id}">${icon('play')}启动 ${label}</button>`;
    return `<div class="term-empty" data-term-empty="${id}" style="display:${show ? 'grid' : 'none'}">
      <div class="term-empty-inner">
        ${icon(isError ? 'shield-alert' : 'terminal')}
        <h4>${isError ? '终端启动失败' : `${label} 终端未运行`}</h4>
        <p>${esc(isError ? term.error || '请检查启动命令与工作目录。' : options.hint || '点击下方按钮启动服务；终端使用真实 ConPTY，可直接键盘交互。')}</p>
        ${action}
      </div>
    </div>`;
  }

  function terminalCard(id, { pageMode = false } = {}) {
    const term = state.terminals[id] || { state: 'idle' };
    const label = TERMINAL_LABELS[id] || id;
    const command = state.config?.resolvedCommands?.[id] || '';
    const cwd = id === 'gscore' ? state.config?.paths?.gscoreDir : state.config?.paths?.nonebotDir;
    return `<section class="term-card">
      <div class="term-bar">
        <div class="term-dots"><i></i><i></i><i></i></div>
        <div class="term-cmd"><b>${esc(label)}</b> · ${esc(command || '未配置命令')}</div>
        <span data-term-pill="${id}">${pill(term.state === 'running' ? 'running' : term.state === 'starting' ? 'starting' : term.state === 'error' ? 'error' : 'stopped', term.state === 'running' ? '运行中' : term.state === 'starting' ? '启动中' : term.state === 'error' ? '异常' : '未运行')}</span>
      </div>
      <div class="term-body">
        <div class="term-host" id="${pageMode ? 'term-host-nonebot-page' : 'term-host-' + id}"></div>
        ${termEmpty(id, label)}
      </div>
      <div class="term-foot">
        <span>${icon('folder')} ${esc(cwd || '')}</span>
        <span class="hint">${icon('info')} ConPTY · 点击终端后可直接输入，Ctrl+C 中断</span>
      </div>
    </section>`;
  }

  function termActions(id, { compact = false } = {}) {
    const term = state.terminals[id] || { state: 'idle' };
    const running = term.state === 'running' || term.state === 'starting';
    return `<div class="term-actions">
      <button class="btn sm danger" data-action="term-stop" data-id="${id}" data-term-stop-btn="${id}" ${running ? '' : 'hidden'}>${icon('stop')}停止</button>
      <button class="btn sm primary" data-action="term-start" data-id="${id}" data-term-start-btn="${id}" ${running ? 'hidden' : ''}>${icon('play')}启动</button>
      <button class="btn sm" data-action="term-restart" data-id="${id}">${icon('restart')}重启</button>
      <button class="btn sm" data-action="term-copy" data-id="${id}">${icon('copy')}复制</button>
      <button class="btn sm ghost" data-action="term-clear" data-id="${id}">${icon('trash')}清空</button>
      ${compact ? '' : `<button class="btn sm ghost icon-only" data-action="term-bottom" data-id="${id}" title="滚动到底部">${icon('download')}</button>`}
    </div>`;
  }

  function renderTerminalPage() {
    const id = state.terminalTab;
    const term = state.terminals[id] || { state: 'idle' };
    const command = state.config?.resolvedCommands?.[id] || '';
    const cwd = id === 'gscore' ? state.config?.paths?.gscoreDir : state.config?.paths?.nonebotDir;
    const external =
      state.services[id]?.portOpen && !['running', 'starting', 'stopping'].includes(term.state);
    return `
      <div class="term-head">
        <div class="term-head-left">
          <div>
            <h1>双终端</h1>
            <div class="sub">${esc(command)} · ${esc(cwd || '')}</div>
          </div>
          <div class="term-switch" role="tablist">
            <button data-action="term-tab" data-id="gscore" class="${id === 'gscore' ? 'active' : ''}">
              <span class="dot ${state.terminals.gscore?.state === 'running' ? 'on' : state.terminals.gscore?.state === 'starting' ? 'warn' : ''}"></span>GsCore
            </button>
            <button data-action="term-tab" data-id="nonebot" class="${id === 'nonebot' ? 'active' : ''}">
              <span class="dot ${state.terminals.nonebot?.state === 'running' ? 'on' : state.terminals.nonebot?.state === 'starting' ? 'warn' : ''}"></span>NoneBot
            </button>
          </div>
        </div>
        ${termActions(id)}
      </div>
      ${external ? `<div class="note warn" style="margin-bottom:10px">${icon('alert')}<span>${esc(TERMINAL_LABELS[id])} 正由星枢之外的进程运行（端口 ${state.services[id]?.port}）。终端无法挂载已有进程；可在服务卡片中结束它，再由星枢启动以获得完整日志。</span></div>` : ''}
      <section class="term-card">
        <div class="term-bar">
          <div class="term-dots"><i></i><i></i><i></i></div>
          <div class="term-cmd"><b>${esc(TERMINAL_LABELS[id])}</b> · ${esc(command || '未配置命令')}</div>
          <span data-term-pill="${id}">${pill(term.state === 'running' ? 'running' : term.state === 'starting' ? 'starting' : term.state === 'error' ? 'error' : 'stopped', term.state === 'running' ? '运行中' : term.state === 'starting' ? '启动中' : term.state === 'error' ? '异常' : '未运行')}</span>
        </div>
        <div class="term-body">
          <div class="term-pane ${id === 'gscore' ? 'active' : ''}" data-term-pane="gscore">
            <div class="term-host" id="term-host-gscore"></div>
            ${termEmpty('gscore', 'GsCore', { hint: external ? '该服务正由外部进程运行，星枢无法挂载其终端。可先结束外部进程，再由星枢启动。' : undefined })}
          </div>
          <div class="term-pane ${id === 'nonebot' ? 'active' : ''}" data-term-pane="nonebot">
            <div class="term-host" id="term-host-nonebot"></div>
            ${termEmpty('nonebot', 'NoneBot', { hint: external ? '该服务正由外部进程运行，星枢无法挂载其终端。可先结束外部进程，再由星枢启动。' : undefined })}
          </div>
        </div>
        <div class="term-foot">
          <span>${icon('folder')} ${esc(cwd || '')}</span>
          <span class="hint">${icon('info')} 真实 ConPTY · 支持交互式命令与 Ctrl+C</span>
        </div>
      </section>`;
  }

  function renderNonebotPage() {
    const term = state.terminals.nonebot || { state: 'idle' };
    const command = state.config?.resolvedCommands?.nonebot || '';
    const py = state.config?.paths?.nonebotDir
      ? `${state.config.paths.nonebotDir}\\.venv\\Scripts\\python.exe`
      : '';
    const dir = state.config?.paths?.nonebotDir || '';
    const external =
      state.services.nonebot?.portOpen && !['running', 'starting', 'stopping'].includes(term.state);
    return `
      <div class="term-head">
        <div class="term-head-left">
          <div>
            <h1>NoneBot 运行时</h1>
            <div class="sub">OneBot V11 · FastAPI 驱动 · 自动读取 pyproject.toml</div>
          </div>
          <span data-term-pill="nonebot">${pill(term.state === 'running' ? 'running' : term.state === 'starting' ? 'starting' : term.state === 'error' ? 'error' : 'stopped', term.state === 'running' ? '运行中' : term.state === 'starting' ? '启动中' : term.state === 'error' ? '异常' : '未运行')}</span>
        </div>
        ${termActions('nonebot')}
      </div>
      ${external ? `<div class="note warn" style="margin-bottom:10px">${icon('alert')}<span>NoneBot 正由星枢之外的进程运行（端口 ${state.services.nonebot?.port}）。终端无法挂载已有进程；可先结束外部进程，再由星枢启动。</span></div>` : ''}
      <div class="split">
        ${terminalCard('nonebot', { pageMode: true })}
        <aside class="side-stack">
          <div class="kv-card">
            <h4>运行信息</h4>
            <div class="kv"><span>工作目录</span><strong title="${esc(dir)}">${esc(dir)}</strong></div>
            <div class="kv"><span>Python</span><strong title="${esc(py)}">${esc(py)}</strong></div>
            <div class="kv"><span>监听端口</span><strong>${esc(String(state.config?.ports?.nonebot || 8080))}</strong></div>
            <div class="kv"><span>进程 PID</span><strong>${esc(term.pid || '—')}</strong></div>
            <div class="kv"><span>启动命令</span><strong title="${esc(command)}">${esc(command)}</strong></div>
          </div>
          <div class="kv-card">
            <h4>快捷操作</h4>
            <div style="display:flex;flex-direction:column;gap:7px">
              <button class="btn sm" data-action="open-path" data-path="${esc(dir)}">${icon('folder')}打开项目目录</button>
              <button class="btn sm" data-action="goto" data-route="settings">${icon('settings')}编辑启动命令</button>
              <button class="btn sm" data-action="open-env" data-path="${esc(dir)}">${icon('git')}查看 .env 配置</button>
            </div>
          </div>
          <div class="note">
            ${icon('info')}
            <span>NoneBot 项目本身没有 bot.py，星枢会把内置引导脚本写入用户数据目录，避免修改你的项目文件。插件通过 pyproject.toml 的 [tool.nonebot] 自动加载。</span>
          </div>
          <div class="note warn">
            ${icon('alert')}
            <span>OneBot 适配器需要与协议端的 WebSocket 配置一致；若端口未监听，请检查 .env 网络配置。</span>
          </div>
        </aside>
      </div>`;
  }

  // ---------------------------------------------------------------- settings

  function pathField(label, key, value, kind) {
    return `<div class="field">
      <label>${esc(label)}</label>
      <div class="path-row">
        <input class="input mono" data-field="paths.${key}" value="${esc(value || '')}" spellcheck="false" />
        <button class="btn sm" data-action="pick-path" data-pick="paths.${key}" data-kind="${kind}">${icon('folder')}浏览</button>
      </div>
    </div>`;
  }

  function textField(label, key, value, { hint, mono = false, placeholder = '' } = {}) {
    return `<div class="field">
      <label>${esc(label)}</label>
      <input class="input ${mono ? 'mono' : ''}" data-field="${key}" value="${esc(value || '')}" placeholder="${esc(placeholder)}" spellcheck="false" />
      ${hint ? `<div class="hint">${hint}</div>` : ''}
    </div>`;
  }

  function numberField(label, key, value) {
    return `<div class="field">
      <label>${esc(label)}</label>
      <input class="input mono" type="number" min="1" max="65535" data-field="${key}" value="${esc(value)}" />
    </div>`;
  }

  function toggleField(label, sub, key, checked) {
    return `<div class="toggle-row">
      <div class="toggle-copy"><strong>${esc(label)}</strong><span>${esc(sub)}</span></div>
      <label class="switch"><input type="checkbox" data-field="${key}" ${checked ? 'checked' : ''} /><i></i></label>
    </div>`;
  }

  function renderSettingsPage() {
    const cfg = state.config;
    if (!cfg) return '';
    return `
      <header class="page-head">
        <div>
          <div class="eyebrow">CONFIGURATION</div>
          <h1>设置</h1>
          <div class="sub">所有路径都针对当前这台电脑。修改后保存即可，端口与 URL 会在下次连接时生效。</div>
        </div>
        <div class="page-actions">
          <button class="btn" data-action="open-config">${icon('folder')}配置目录</button>
          <button class="btn" data-action="check-env">${icon('shield')}环境自检</button>
        </div>
      </header>

      <div class="settings-grid">
        <div class="form-card span-2">
          <div class="form-card-head">
            ${icon('folder')}
            <div><h3>项目路径</h3><p>GsCore 与 NoneBot 的位置</p></div>
          </div>
          <div class="form-grid">
            ${pathField('GsCore 项目目录', 'gscoreDir', cfg.paths.gscoreDir, 'directory')}
            ${pathField('NoneBot 项目目录', 'nonebotDir', cfg.paths.nonebotDir, 'directory')}
          </div>
        </div>

        <div class="form-card">
          <div class="form-card-head">
            ${icon('link')}
            <div><h3>本地地址</h3><p>内嵌页面使用的地址</p></div>
          </div>
          <div class="form-grid">
            ${textField('GsCore 控制台', 'urls.gscore', cfg.urls.gscore, { mono: true, hint: '默认 localhost:8765/app/#/home' })}
          </div>
        </div>

        <div class="form-card">
          <div class="form-card-head">
            ${icon('server')}
            <div><h3>端口探测</h3><p>用于判断服务是否真正就绪</p></div>
          </div>
          <div class="form-grid">
            ${numberField('GsCore', 'ports.gscore', cfg.ports.gscore)}
            ${numberField('NoneBot', 'ports.nonebot', cfg.ports.nonebot)}
          </div>
          <div class="hint" style="margin-top:10px;color:var(--dim);font-size:10px;line-height:1.7">GsCore 会同时检查端口与 Web 控制台 HTTP 响应，确认启动成功后才内嵌页面。</div>
        </div>

        <div class="form-card span-2">
          <div class="form-card-head">
            ${icon('terminal')}
            <div><h3>启动命令</h3><p>GsCore 固定以 cmd 批处理执行：cd /d 项目目录，然后再运行命令</p></div>
          </div>
          <div class="form-grid">
            ${textField('GsCore 命令', 'commands.gscore', cfg.commands.gscore, { mono: true, hint: '默认 <code>uv run core</code>；工作目录会在 cmd 中 cd 到 GsCore 项目目录' })}
            ${textField('NoneBot 命令', 'commands.nonebot', cfg.commands.nonebot, { mono: true, hint: '可用占位符 {nonebotPython} 与 {bootstrap}；默认由星枢引导脚本启动' })}
            <div class="field span-2">
              <label>NoneBot 解析结果</label>
              <input class="input mono" value="${esc(cfg.resolvedCommands.nonebot)}" readonly />
              <div class="hint">引导脚本：${esc(cfg.bootstrapPath)}（不会修改 awesome-bot 项目）</div>
            </div>
          </div>
        </div>

        <div class="form-card">
          <div class="form-card-head">
            ${icon('zap')}
            <div><h3>自动启动</h3><p>星枢启动后自动拉起服务</p></div>
          </div>
          ${toggleField('启动 GsCore', '应用启动后执行 uv run core', 'autoStart.gscore', cfg.autoStart.gscore)}
          ${toggleField('启动 NoneBot', '应用启动后启动机器人运行时', 'autoStart.nonebot', cfg.autoStart.nonebot)}
        </div>

        <div class="form-card">
          <div class="form-card-head">
            ${icon('settings')}
            <div><h3>行为</h3><p>窗口与退出策略</p></div>
          </div>
          ${toggleField('显示托盘图标', '可从托盘快速启动服务或显示主界面', 'behavior.tray', cfg.behavior.tray)}
          ${toggleField('关闭窗口时最小化到托盘', '不退出程序，服务保持运行', 'behavior.closeToTray', cfg.behavior.closeToTray)}
          ${toggleField('退出时停止终端服务', '关闭星枢时结束由它启动的 GsCore / NoneBot 终端', 'behavior.stopTerminalsOnExit', cfg.behavior.stopTerminalsOnExit)}
        </div>

        <div class="form-card span-2">
          <div class="form-card-head">
            ${icon('shield')}
            <div><h3>环境自检</h3><p>检查路径、命令与端口，不会启动或停止任何服务</p></div>
            <button class="btn sm" data-action="check-env">${icon('refresh')}开始检查</button>
          </div>
          <div id="env-result" class="env-result">
            <div class="env-placeholder">点击“开始检查”后，这里会显示路径、Python、uv 与端口状态。</div>
          </div>
        </div>
      </div>

      <div class="savebar">
        <div class="left">配置保存到 ${esc(state.env?.configFile || '')}<br />修改启动命令或路径后，请重启对应服务使其生效。</div>
        <div class="right">
          <button class="btn" data-action="reset-settings">${icon('restart')}恢复默认</button>
          <button class="btn primary" data-action="save-settings">${icon('save')}保存设置</button>
        </div>
      </div>`;
  }

  // ---------------------------------------------------------------- bindings

  function updateServiceBindings() {
    for (const id of Object.keys(SERVICE_META)) {
      const svc = serviceOf(id);
      $$(`[data-svc-pill="${id}"]`).forEach((node) => {
        node.innerHTML = `<i class="dot"></i>${esc(phaseLabel(svc.phase))}`;
        node.className = `pill ${phaseClass(svc.phase)}`;
      });
      $$(`[data-svc-detail="${id}"]`).forEach((node) => {
        node.textContent = svc.detail || '';
      });
      const running = ['running', 'starting'].includes(svc.phase);
      $$(`[data-svc-start="${id}"]`).forEach((button) => {
        button.hidden = running;
      });
      $$(`[data-svc-stop="${id}"]`).forEach((button) => {
        button.hidden = !running;
      });
    }
  }

  function updateTerminalBindings() {
    const terminalPhase = (stateValue) => {
      if (stateValue === 'running') return { phase: 'running', label: '运行中' };
      if (stateValue === 'starting') return { phase: 'starting', label: '启动中' };
      if (stateValue === 'error') return { phase: 'error', label: '异常' };
      if (stateValue === 'stopping') return { phase: 'warning', label: '停止中' };
      return { phase: 'stopped', label: '未运行' };
    };

    for (const id of ['gscore', 'nonebot']) {
      const term = state.terminals[id] || { state: 'idle' };
      $$(`[data-term-empty="${id}"]`).forEach((node) => {
        node.style.display = ['running', 'starting', 'stopping'].includes(term.state) ? 'none' : 'grid';
        const title = $('h4', node);
        const text = $('p', node);
        const button = $('[data-action="term-start"]', node);
        if (term.state === 'error') {
          if (title) title.textContent = '终端启动失败';
          if (text) text.textContent = term.error || '请检查启动命令与工作目录。';
        }
        if (button) button.dataset.id = id;
      });
      const info = terminalPhase(term.state);
      const running = ['running', 'starting', 'stopping'].includes(term.state);
      $$(`[data-term-pill="${id}"]`).forEach((node) => {
        node.className = `pill ${info.phase}`;
        node.innerHTML = `<i class="dot"></i>${info.label}`;
      });
      $$(`[data-term-start-btn="${id}"]`).forEach((button) => {
        button.hidden = running;
        button.disabled = running;
      });
      $$(`[data-term-stop-btn="${id}"]`).forEach((button) => {
        button.hidden = !running;
        button.disabled = !running;
      });
    }

    $$('[data-term-pane]').forEach((pane) => {
      pane.classList.toggle('active', pane.dataset.termPane === state.terminalTab);
    });

    $$('.term-switch button').forEach((button) => {
      const dot = $('.dot', button);
      if (!dot) return;
      const stateValue = state.terminals[button.dataset.id]?.state;
      dot.className = `dot ${stateValue === 'running' ? 'on' : stateValue === 'starting' ? 'warn' : ''}`;
      button.classList.toggle('active', button.dataset.id === state.terminalTab);
    });
  }

  function updateEmbeddedControls() {
    const id = embeddedIdForRoute();
    if (!id) return;
    const info = state.embedded?.[id];
    const urlNode = $('#embedded-url');
    if (urlNode) {
      const fallback = state.config?.urls?.[id] || '';
      urlNode.textContent = info?.url || fallback;
    }
    const progress = $('#web-progress');
    if (progress) progress.classList.toggle('on', Boolean(info?.loading));
    $$('[data-embed-back]').forEach((btn) => {
      btn.disabled = !info?.canGoBack;
    });
    $$('[data-embed-forward]').forEach((btn) => {
      btn.disabled = !info?.canGoForward;
    });

    if (info?.failed && state.services.gscore?.phase === 'running') {
      const ph = $('#view-placeholder');
      if (ph && ph.dataset.error !== '1') {
        ph.dataset.error = '1';
        ph.innerHTML = `<div class="placeholder-card">
          <div class="placeholder-icon">${icon('shield-alert')}</div>
          <h3>页面加载失败</h3>
          <p>${esc(info.error || '无法连接到目标页面。服务可能尚未就绪，或地址不可达。')}</p>
          <div class="placeholder-actions">
            <button class="btn primary" data-action="retry-embed" data-id="${id}">${icon('refresh')}重新加载</button>
            <button class="btn" data-action="external-embedded" data-id="${id}">${icon('external')}在浏览器打开</button>
          </div>
          <div class="placeholder-foot">${esc(info.url || '')}</div>
        </div>`;
      }
    }
  }

  function updateStatsUI() {
    const cpu = state.stats.cpu || 0;
    const mem = state.stats.memPercent || 0;
    const cpuNode = $('#stat-cpu');
    if (cpuNode) cpuNode.innerHTML = `${cpu}<small>%</small>`;
    const cpuBar = $('#stat-cpu-bar');
    if (cpuBar) cpuBar.style.width = `${cpu}%`;
    const memNode = $('#stat-mem');
    if (memNode) memNode.innerHTML = `${mem}<small>%</small>`;
    const memBar = $('#stat-mem-bar');
    if (memBar) memBar.style.width = `${mem}%`;
    const memFoot = $('#stat-mem-foot');
    if (memFoot) memFoot.textContent = `${formatBytes(state.stats.memUsed)} / ${formatBytes(state.stats.memTotal)}`;
    const upNode = $('#stat-uptime');
    if (upNode) upNode.textContent = formatUptime(state.stats.uptime);
    const hero = $('#hero-online');
    if (hero) hero.textContent = onlineCount();
    const ring = $('.hero-ring');
    if (ring) ring.style.setProperty('--p', Math.round((onlineCount() / 2) * 100));
  }

  function applyEmbeddedSnapshot(snapshot) {
    state.embedded = snapshot || {};
    updateEmbeddedControls();
  }

  function applyStatus(services) {
    if (!services) return;
    const previous = state.services;
    const next = { ...state.services, ...services };
    state.services = next;
    updateShell();
    updateServiceBindings();
    updateStatsUI();
    updateTerminalBindings();

    if (state.route === 'dashboard') {
      const hero = $('#hero-online');
      if (hero) hero.textContent = onlineCount();
    }

    if (state.route === 'gscore') {
      const phase = next.gscore?.phase;
      const prevPhase = previous.gscore?.phase;
      if (phase === 'running') {
        syncEmbedded();
      } else if (phase !== prevPhase) {
        render();
        return;
      } else {
        renderStartupLog();
      }
    }
  }

  // ---------------------------------------------------------------- events: services

  async function refreshStatus({ silent = true } = {}) {
    try {
      const result = await window.aurora.services.status();
      if (result?.services) applyStatus(result.services);
      if (!silent) toast('状态已刷新', 'success');
    } catch (error) {
      if (!silent) toast('刷新失败：' + (error?.message || '未知错误'), 'error');
    }
  }

  async function startService(id, button) {
    await withBusy(button, async () => {
      const result = await window.aurora.services.start(id);
      if (result.ok) {
        state.logs[id] = '';
        toast(`${SERVICE_META[id]?.name || id} 启动指令已发送`, 'success');
        setMiniTab(id);
        await refreshStatus();
        if (state.route === 'gscore') {
          render();
        }
      } else {
        toast(result.error || '启动失败', 'error');
        await refreshStatus();
        if (state.route === 'gscore') render();
      }
    });
  }

  async function stopService(id, button) {
    const term = state.terminals[id];
    const external =
      state.services[id]?.portOpen && !['running', 'starting'].includes(term?.state);
    if (external) {
      const ok = await confirmAction({
        title: `结束 ${SERVICE_META[id]?.name || id}？`,
        message: '该服务正由星枢之外的进程运行，结束操作会终止监听端口的进程树。',
        detail: '如果你仍需要该服务，可稍后从星枢重新启动。',
        danger: true,
        buttons: ['取消', '结束进程'],
      });
      if (!ok) return;
    }
    await withBusy(button, async () => {
      const result = await window.aurora.services.stop(id);
      if (result.ok) {
        toast(`${SERVICE_META[id]?.name || id} 已停止`, 'success');
        await refreshStatus();
      } else {
        toast(result.error || '停止失败', 'error');
      }
    });
  }

  async function restartService(id, button) {
    await withBusy(button, async () => {
      const result = await window.aurora.services.restart(id);
      if (result.ok) toast(`${SERVICE_META[id]?.name || id} 正在重启`, 'success');
      else toast(result.error || '重启失败', 'error');
      await refreshStatus();
    });
  }

  function openService(id) {
    navigate(id === 'nonebot' ? 'nonebot' : 'gscore');
  }

  // ---------------------------------------------------------------- events: terminals

  async function terminalAction(action, id, button) {
    const label = TERMINAL_LABELS[id] || id;
    if (action === 'start') {
      if (
        state.services[id]?.portOpen &&
        !['running', 'starting'].includes(state.terminals[id]?.state)
      ) {
        const ok = await confirmAction({
          title: '服务已在外部运行',
          message: `端口 ${state.services[id].port} 已监听，星枢无法接管这个进程的终端。`,
          detail: '继续启动会尝试创建第二个实例，通常会因为端口被占用而失败。可以先在服务卡片中结束外部进程，再由星枢启动。',
          danger: true,
          buttons: ['取消', '仍然启动'],
        });
        if (!ok) return;
      }
      await withBusy(button, async () => {
        const result = await window.aurora.terminals.start(id);
        if (result.ok) toast(`${label} 终端已启动`, 'success');
        else toast(result.error || '启动失败', 'error');
        await refreshStatus();
      });
    } else if (action === 'stop') {
      const ok = await confirmAction({
        title: `停止 ${label} 终端？`,
        message: '由星枢启动的进程树会被结束。',
        danger: true,
        buttons: ['取消', '停止'],
      });
      if (!ok) return;
      await withBusy(button, async () => {
        const result = await window.aurora.terminals.stop(id);
        if (result.ok) toast(`${label} 已停止`, 'success');
        else toast(result.error || '停止失败', 'error');
        await refreshStatus();
      });
    } else if (action === 'restart') {
      await withBusy(button, async () => {
        const result = await window.aurora.terminals.restart(id);
        if (result.ok) toast(`${label} 正在重启`, 'success');
        else toast(result.error || '重启失败', 'error');
        await refreshStatus();
      });
    } else if (action === 'clear') {
      await window.aurora.terminals.clear(id);
      state.logs[id] = '';
      for (const entry of state.terms.filter((item) => item.id === id)) {
        entry.term.clear();
      }
      toast('终端缓冲区已清空', 'success');
    } else if (action === 'copy') {
      const result = await window.aurora.terminals.buffer(id);
      const text = stripAnsi(result?.data || '');
      if (!text) {
        toast('当前没有可复制的内容', 'warn');
        return;
      }
      await navigator.clipboard.writeText(text);
      toast('终端输出已复制到剪贴板', 'success');
    } else if (action === 'bottom') {
      for (const entry of state.terms.filter((item) => item.id === id)) {
        entry.term.scrollToBottom();
      }
    }
  }

  function switchTerminalTab(id) {
    state.terminalTab = id === 'nonebot' ? 'nonebot' : 'gscore';
    const label = TERMINAL_LABELS[state.terminalTab];
    const command = state.config?.resolvedCommands?.[state.terminalTab] || '';
    const cwd =
      state.terminalTab === 'gscore'
        ? state.config?.paths?.gscoreDir
        : state.config?.paths?.nonebotDir;

    $$('.term-switch button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.id === state.terminalTab);
    });
    $$('[data-term-pane]').forEach((pane) => {
      pane.classList.toggle('active', pane.dataset.termPane === state.terminalTab);
    });

    $$('.term-head .term-actions [data-action^="term-"]').forEach((button) => {
      button.dataset.id = state.terminalTab;
      if (button.hasAttribute('data-term-start-btn')) {
        button.setAttribute('data-term-start-btn', state.terminalTab);
      }
      if (button.hasAttribute('data-term-stop-btn')) {
        button.setAttribute('data-term-stop-btn', state.terminalTab);
      }
    });

    const bar = $('.term-head .sub');
    if (bar) bar.textContent = `${command} · ${cwd}`;
    const cardCommand = $('.term-card .term-cmd');
    if (cardCommand) {
      cardCommand.innerHTML = `<b>${esc(label)}</b> · ${esc(command || '未配置命令')}`;
    }
    const cardPill = $('.term-card .term-bar [data-term-pill]');
    if (cardPill) cardPill.setAttribute('data-term-pill', state.terminalTab);
    const cardPath = $('.term-card .term-foot > span');
    if (cardPath) cardPath.innerHTML = `${icon('folder')} ${esc(cwd || '')}`;

    updateTerminalBindings();
    const host = $('#term-host-' + state.terminalTab);
    if (host) {
      if (!state.terms.some((entry) => entry.host === host)) {
        mountTerminal(host, state.terminalTab);
      } else {
        requestAnimationFrame(() => fitAllTerms());
      }
    }
  }

  // ---------------------------------------------------------------- events: embedded

  async function retryEmbed(id) {
    const slot = $('#view-slot');
    if (slot) {
      const rect = slot.getBoundingClientRect();
      await window.aurora.embedded.setBounds({
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      });
    }
    state.activeEmbedded = id;
    await window.aurora.embedded.activate(id);
    await window.aurora.embedded.reload(id);
  }

  // ---------------------------------------------------------------- settings

  function collectSettings() {
    const patch = {
      paths: {},
      urls: {},
      ports: {},
      commands: {},
      autoStart: {},
      behavior: {},
    };
    $$('[data-field]').forEach((input) => {
      const path = input.dataset.field;
      if (!path) return;
      const parts = path.split('.');
      let target = patch;
      for (let index = 0; index < parts.length - 1; index += 1) {
        if (!target[parts[index]]) target[parts[index]] = {};
        target = target[parts[index]];
      }
      let value;
      if (input.type === 'checkbox') value = input.checked;
      else if (input.type === 'number') value = Number(input.value);
      else value = input.value.trim();
      target[parts[parts.length - 1]] = value;
    });
    return patch;
  }

  async function saveSettings(button) {
    await withBusy(button, async () => {
      const patch = collectSettings();
      for (const [key, value] of Object.entries(patch.ports)) {
        if (!Number.isInteger(value) || value < 1 || value > 65535) {
          toast(`端口 ${key} 必须是 1-65535 的整数`, 'error');
          return;
        }
      }
      const result = await window.aurora.config.save(patch);
      if (result.ok) {
        state.config = result.config;
        toast('设置已保存，重启对应服务后生效', 'success');
        await refreshStatus();
      } else {
        toast(result.error || '保存失败', 'error');
      }
    });
  }

  async function resetSettings() {
    const ok = await confirmAction({
      title: '恢复默认设置？',
      message: '所有路径、端口、命令与行为设置都会恢复为初始值。',
      danger: true,
      buttons: ['取消', '恢复默认'],
    });
    if (!ok) return;
    const result = await window.aurora.config.reset();
    if (result.ok) {
      state.config = result.config;
      toast('已恢复默认设置', 'success');
      render();
    }
  }

  async function checkEnvironment(button) {
    await withBusy(button, async () => {
      const result = await window.aurora.services.checkEnv();
      const host = $('#env-result');
      if (!host) return;
      host.innerHTML = result.checks
        .map((check) => {
          const iconName = check.ok ? 'check' : check.level === 'info' ? 'info' : 'alert';
          return `<div class="env-item ${check.ok ? 'ok' : check.level || 'error'}">
            ${icon(iconName)}
            <div><strong>${esc(check.label)}</strong><span>${esc(check.detail || '')}</span></div>
          </div>`;
        })
        .join('');
    });
  }

  async function pickPath(button) {
    const target = button.dataset.pick;
    const kind = button.dataset.kind;
    const input = $(`[data-field="${target}"]`);
    if (!input) return;
    const result = await window.aurora.ui.pickFile({
      title: kind === 'directory' ? '选择目录' : '选择文件',
      directory: kind === 'directory',
      defaultPath: input.value || undefined,
    });
    if (result.ok && result.path) {
      input.value = result.path;
      input.focus();
    }
  }

  // ---------------------------------------------------------------- global events

  function bindGlobalEvents() {
    document.addEventListener('click', async (event) => {
      const navButton = event.target.closest('[data-nav]');
      if (navButton) {
        navigate(navButton.dataset.nav);
        return;
      }

      const target = event.target.closest('[data-action]');
      if (!target) return;
      const action = target.dataset.action;
      const id = target.dataset.id;

      switch (action) {
        case 'goto':
          navigate(target.dataset.route);
          break;
        case 'refresh-status':
          await refreshStatus({ silent: false });
          break;
        case 'start-all': {
          await withBusy(target, async () => {
            const result = await window.aurora.services.startAll();
            const failed = Object.entries(result).filter(([, value]) => !value.ok);
            if (failed.length) toast(`部分服务启动失败：${failed.map(([key]) => key).join(', ')}`, 'error');
            else toast('核心服务启动指令已发送', 'success');
            await refreshStatus();
          });
          break;
        }
        case 'start-service':
          await startService(id, target);
          break;
        case 'stop-service':
          await stopService(id, target);
          break;
        case 'restart-service':
          await restartService(id, target);
          break;
        case 'open-service':
          openService(id);
          break;
        case 'term-tab':
          switchTerminalTab(id);
          break;
        case 'term-start':
          await terminalAction('start', id, target);
          break;
        case 'term-stop':
          await terminalAction('stop', id, target);
          break;
        case 'term-restart':
          await terminalAction('restart', id, target);
          break;
        case 'term-clear':
          await terminalAction('clear', id, target);
          break;
        case 'term-copy':
          await terminalAction('copy', id, target);
          break;
        case 'term-bottom':
          await terminalAction('bottom', id, target);
          break;
        case 'minitab':
          setMiniTab(target.dataset.minitab);
          break;
        case 'reload-embedded':
          await window.aurora.embedded.reload(id);
          break;
        case 'back-embedded':
          await window.aurora.embedded.back(id);
          break;
        case 'forward-embedded':
          await window.aurora.embedded.forward(id);
          break;
        case 'home-embedded':
          await window.aurora.embedded.home(id);
          break;
        case 'zoom-in':
          await window.aurora.embedded.zoom(id, 0.5);
          break;
        case 'zoom-out':
          await window.aurora.embedded.zoom(id, -0.5);
          break;
        case 'external-embedded':
          await window.aurora.embedded.openExternal(id);
          break;
        case 'devtools-embedded':
          await window.aurora.embedded.devtools(id);
          break;
        case 'retry-embed':
          await retryEmbed(id);
          break;
        case 'open-path':
        case 'open-env':
          await window.aurora.ui.openPath(target.dataset.path);
          break;
        case 'open-config':
          await window.aurora.config.openFolder();
          break;
        case 'pick-path':
          await pickPath(target);
          break;
        case 'save-settings':
          await saveSettings(target);
          break;
        case 'reset-settings':
          await resetSettings();
          break;
        case 'check-env':
          await checkEnvironment(target);
          break;
        default:
          break;
      }
    });

    document.addEventListener('keydown', (event) => {
      const ctrl = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (ctrl && key === 'r') {
        const id = embeddedIdForRoute();
        if (id) {
          event.preventDefault();
          window.aurora.embedded.reload(id).catch(() => {});
        }
        return;
      }
      if (event.key === 'F5' && embeddedIdForRoute()) {
        event.preventDefault();
        window.aurora.embedded.reload(embeddedIdForRoute()).catch(() => {});
        return;
      }
      if (ctrl && /^[1-5]$/.test(key)) {
        event.preventDefault();
        const item = NAV[Number(key) - 1];
        if (item) navigate(item.id);
        return;
      }
      if (ctrl && key === ',') {
        event.preventDefault();
        navigate('settings');
      }
    });

    window.addEventListener('hashchange', () => render());
    window.addEventListener(
      'resize',
      debounce(() => {
        fitAllTerms();
        updateSlotBounds();
      }, 100)
    );

    $('#win-min').addEventListener('click', () => window.aurora.window.minimize());
    $('#win-max').addEventListener('click', async () => {
      const result = await window.aurora.window.toggleMaximize();
      if (result?.ok) updateMaxIcon(result.maximized);
    });
    $('#win-close').addEventListener('click', () => window.aurora.window.close());
    $('#titlebar').addEventListener('dblclick', async (event) => {
      if (event.target.closest('button')) return;
      const result = await window.aurora.window.toggleMaximize();
      if (result?.ok) updateMaxIcon(result.maximized);
    });

    window.aurora.on('status:update', (payload) => {
      applyStatus(payload?.services);
    });

    window.aurora.on('terminal:state', (payload) => {
      if (!payload?.id) return;
      state.terminals[payload.id] = payload.state;
      updateTerminalBindings();
      updateServiceBindings();
    });

    window.aurora.on('terminal:data', (payload) => {
      if (!payload?.id || typeof payload.data !== 'string') return;
      const id = payload.id;
      if (id === 'gscore' || id === 'nonebot') {
        state.logs[id] = (state.logs[id] + payload.data).slice(-30000);
        scheduleMiniLog();
        if (id === 'gscore' && state.route === 'gscore' && state.services.gscore?.phase !== 'running') {
          renderStartupLog();
        }
      }
      for (const entry of state.terms) {
        if (entry.id !== id || entry.disposed) continue;
        try {
          entry.term.write(payload.data);
        } catch {
          /* ignore */
        }
      }
    });

    window.aurora.on('embedded:state', (snapshot) => {
      applyEmbeddedSnapshot(snapshot);
    });

    window.aurora.on('window:maximized', (value) => updateMaxIcon(value));

    window.aurora.on('toast', (payload) => {
      if (payload?.message) toast(payload.message, payload.type || 'info');
    });

    window.aurora.on('config:changed', (payload) => {
      if (payload) state.config = payload;
    });
  }

  // ---------------------------------------------------------------- boot

  async function init() {
    try {
      const data = await window.aurora.bootstrap();
      state.config = data.config;
      state.services = data.services || {};
      state.terminals = data.terminals || {};
      state.embedded = data.embedded || {};
      state.stats = data.stats || {};
      state.env = data.env || {};
      state.lowIntegrity = Boolean(data.env?.lowIntegrity);
      state.initialized = true;

      const params = new URLSearchParams(location.search);
      let { route } = currentRoute();
      const requestedPage = params.get('page');
      if (requestedPage && NAV.some((item) => item.id === requestedPage)) route = requestedPage;
      history.replaceState(null, '', `#/${route}`);

      buildNav();
      bindGlobalEvents();
      updateMaxIcon(Boolean(data.window?.maximized));
      render();

      const version = $('#ver');
      if (version) version.textContent = `v${data.env?.appVersion || '1.0.0'} · AURORA`;

      Promise.all([
        window.aurora.terminals.buffer('gscore').catch(() => null),
        window.aurora.terminals.buffer('nonebot').catch(() => null),
      ]).then(([gscore, nonebot]) => {
        if (gscore?.data) state.logs.gscore = gscore.data;
        if (nonebot?.data) state.logs.nonebot = nonebot.data;
        if (state.route === 'dashboard') renderMiniLog();
        if (state.route === 'gscore') renderStartupLog();
      });

      setInterval(async () => {
        if (document.hidden) return;
        try {
          const stats = await window.aurora.system.stats();
          state.stats = stats;
          updateStatsUI();
        } catch {
          /* ignore */
        }
      }, 3000);

      setTimeout(() => boot.classList.add('hidden'), 250);
    } catch (error) {
      console.error(error);
      if (boot) {
        boot.innerHTML = `<div class="boot-logo">${icon('shield-alert')}</div>
          <div class="boot-title">控制中枢启动失败</div>
          <div class="boot-text" style="max-width:520px;text-align:center;line-height:1.8">${esc(error?.message || '未知错误')}</div>
          <button class="btn primary" style="margin-top:12px" id="boot-retry">重新加载</button>`;
        $('#boot-retry')?.addEventListener('click', () => location.reload());
      }
    }
  }

  init();
})();
