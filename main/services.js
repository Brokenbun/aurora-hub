'use strict';

const fs = require('fs');
const path = require('path');
const {
  delay,
  execFileAsync,
  findPortPid,
  formatError,
  isDir,
  isFile,
  killTree,
  probeHttp,
  probePort,
} = require('./utils');

class ServiceManager {
  constructor({ config, terminals, logger, onUpdate }) {
    this.config = config;
    this.terminals = terminals;
    this.logger = logger;
    this.onUpdate = onUpdate || (() => {});
    this.lastErrors = {};
    this.lastSignature = '';
    this.timer = null;
    this.refreshing = false;
  }

  startPolling() {
    this.refresh(true);
    clearInterval(this.timer);
    this.timer = setInterval(() => this.refresh(), 3200);
  }

  stopPolling() {
    clearInterval(this.timer);
    this.timer = null;
  }

  async refresh(force = false) {
    if (this.refreshing) {
      await delay(300);
      return this.refresh(force);
    }
    this.refreshing = true;
    try {
      const cfg = this.config.get();
      const [gscorePort, nonebotPort] = await Promise.all([
        probePort(cfg.ports.gscore),
        probePort(cfg.ports.nonebot),
      ]);
      const gscoreHttpUrl = String(cfg.urls.gscore)
        .split('#')[0]
        .replace('//localhost', '//127.0.0.1');
      const gscoreHttp = gscorePort ? await probeHttp(gscoreHttpUrl) : false;

      const gscoreTerm = this.terminals.state('gscore');
      const nonebotTerm = this.terminals.state('nonebot');

      const services = {
        gscore: this._buildGscore(cfg, gscorePort, gscoreHttp, gscoreTerm),
        nonebot: this._buildNonebot(cfg, nonebotPort, nonebotTerm),
      };

      const signature = JSON.stringify(services);
      if (force || signature !== this.lastSignature) {
        this.lastSignature = signature;
        this.onUpdate({ services });
      }
      return { services };
    } finally {
      this.refreshing = false;
    }
  }

  _buildGscore(cfg, portOpen, httpReady, term) {
    const installed = isDir(cfg.paths.gscoreDir);
    const termState = term ? term.state : 'idle';
    const terminalAlive = termState === 'running' || termState === 'starting';
    let phase = 'stopped';
    let detail = '尚未启动';

    if (httpReady) {
      phase = 'running';
      detail = `Web 控制台已就绪 · ${cfg.ports.gscore}`;
    } else if (portOpen) {
      phase = 'starting';
      detail = `端口 ${cfg.ports.gscore} 已监听，等待 Web 控制台响应`;
    } else if (terminalAlive) {
      phase = 'starting';
      detail = 'uv run core 启动中，等待 8765 端口就绪';
    } else if (termState === 'error') {
      phase = 'error';
      detail = term?.error || '启动失败';
    } else if (termState === 'exited') {
      if (term?.exitCode && term.exitCode !== 0) {
        phase = 'error';
        detail = `uv run core 已退出（代码 ${term.exitCode}），请查看终端日志`;
      } else {
        phase = 'stopped';
        detail = '已退出';
      }
    } else if (!installed) {
      phase = 'error';
      detail = 'GsCore 目录不存在，请在设置中修正';
    }

    return {
      id: 'gscore',
      label: 'GsCore',
      kind: 'terminal',
      installed,
      phase,
      running: phase === 'running',
      terminalState: termState,
      pid: term?.pid || null,
      port: cfg.ports.gscore,
      portOpen,
      httpReady,
      url: cfg.urls.gscore,
      detail,
      error: this.lastErrors.gscore || null,
    };
  }

  _buildNonebot(cfg, portOpen, term) {
    const termState = term ? term.state : 'idle';
    const terminalAlive = termState === 'running' || termState === 'starting';
    let phase = 'stopped';
    let detail = '未启动';
    if (portOpen) {
      phase = 'running';
      detail = `端口 ${cfg.ports.nonebot} 已监听`;
    } else if (terminalAlive) {
      phase = 'starting';
      detail = `进程运行中，等待端口 ${cfg.ports.nonebot}`;
    } else if (termState === 'error') {
      phase = 'error';
      detail = term?.error || '启动失败';
    } else if (termState === 'exited') {
      phase = 'stopped';
      detail = term.exitCode === 0 ? '已退出' : `已退出（代码 ${term.exitCode ?? '?'}）`;
    }
    return {
      id: 'nonebot',
      label: 'NoneBot',
      kind: 'terminal',
      installed: true,
      phase,
      running: phase === 'running',
      terminalState: termState,
      pid: term?.pid || null,
      port: cfg.ports.nonebot,
      portOpen,
      url: null,
      detail,
      error: this.lastErrors.nonebot || null,
    };
  }

  snapshot() {
    const cfg = this.config.get();
    return {
      gscore: this._buildGscore(cfg, false, false, this.terminals.state('gscore')),
      nonebot: this._buildNonebot(cfg, false, this.terminals.state('nonebot')),
    };
  }

  clearError(id) {
    delete this.lastErrors[id];
  }

  async _findGsCorePids() {
    const script =
      "Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'python.exe' -or $_.Name -eq 'core.exe' -or $_.Name -eq 'uv.exe') -and $_.CommandLine -like '*gsuid_core*' } | ForEach-Object { $_.ProcessId }";
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const result = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { timeout: 8000 }
    );
    if (!result.ok) return [];
    return result.stdout
      .split(/\r?\n/)
      .map((line) => Number(line.trim()))
      .filter((pid) => Number.isInteger(pid) && pid > 0);
  }

  _probeWritableDirectory(dir) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const probe = path.join(dir, `.aurora-write-${process.pid}-${Date.now()}.tmp`);
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
      return true;
    } catch {
      return false;
    }
  }

  _openLogForAppend(file) {
    try {
      const handle = fs.openSync(file, 'a');
      fs.closeSync(handle);
      return { ok: true };
    } catch (error) {
      return { ok: false, error };
    }
  }

  async start(id) {
    const cfg = this.config.get();
    this.clearError(id);

    if (id === 'gscore') {
      if (!isDir(cfg.paths.gscoreDir)) {
        const error = `GsCore 目录不存在：${cfg.paths.gscoreDir}`;
        this.lastErrors.gscore = error;
        return { ok: false, error };
      }
      const term = this.terminals.state('gscore');
      const alive = term && ['running', 'starting'].includes(term.state);
      if (alive) return { ok: true, already: true };
      if (await probePort(cfg.ports.gscore)) {
        return { ok: true, already: true, detail: 'GsCore 已在外部运行' };
      }

      // GsCore's logger opens data/logs/<date>.log at import time. If a stale
      // GsCore process is still holding that file, the new process exits with
      // PermissionError. Probe the directory, then clean stale GsCore workers
      // before giving up.
      const now = new Date();
      const logDir = path.join(cfg.paths.gscoreDir, 'data', 'logs');
      const logFile = path.join(
        logDir,
        `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
          now.getDate()
        ).padStart(2, '0')}.log`
      );
      let cleaned = false;
      let logCheck = this._openLogForAppend(logFile);
      if (!logCheck.ok) {
        if (!this._probeWritableDirectory(logDir)) {
          const error = `GsCore 数据目录不可写：${logDir}。请从资源管理器直接双击 启动星枢.bat；若仍失败，请检查该目录的权限。`;
          this.lastErrors.gscore = error;
          return { ok: false, error };
        }

        const stalePids = await this._findGsCorePids();
        for (const pid of stalePids) {
          if (pid !== process.pid) await killTree(pid);
        }
        if (stalePids.length) {
          await delay(800);
          logCheck = this._openLogForAppend(logFile);
          cleaned = logCheck.ok;
        }
        if (!logCheck.ok) {
          const error = stalePids.length
            ? `GsCore 日志文件仍被占用：${logFile}。已尝试结束旧的 GsCore 进程，请在任务管理器结束 python.exe/core.exe 后重试。`
            : `GsCore 日志文件无法打开：${logFile}。可能被其他程序占用或为只读文件，请关闭占用进程后重试。`;
          this.lastErrors.gscore = error;
          return { ok: false, error };
        }
      }

      const result = this.terminals.start('gscore');
      if (!result.ok) this.lastErrors.gscore = result.error;
      await delay(400);
      await this.refresh(true);
      return { ...result, cleaned };
    }

    if (id === 'nonebot') {
      if (!isDir(cfg.paths.nonebotDir)) {
        const error = `NoneBot 目录不存在：${cfg.paths.nonebotDir}`;
        this.lastErrors.nonebot = error;
        return { ok: false, error };
      }
      const term = this.terminals.state('nonebot');
      const alive = term && ['running', 'starting'].includes(term.state);
      if (alive) return { ok: true, already: true };
      if (await probePort(cfg.ports.nonebot)) {
        return { ok: true, already: true, detail: 'NoneBot 已在外部运行' };
      }
      const result = this.terminals.start('nonebot');
      if (!result.ok) this.lastErrors.nonebot = result.error;
      await delay(400);
      await this.refresh(true);
      return result;
    }

    return { ok: false, error: '未知服务' };
  }

  async stop(id) {
    const cfg = this.config.get();
    this.clearError(id);
    if (id !== 'gscore' && id !== 'nonebot') {
      return { ok: false, error: '未知服务' };
    }
    const term = this.terminals.state(id);
    const alive = term && ['running', 'starting'].includes(term.state);
    let result = { ok: true };
    if (alive) {
      result = await this.terminals.stop(id);
      await delay(600);
    }
    const port = cfg.ports[id];
    if (await probePort(port)) {
      const pid = await findPortPid(port);
      if (pid && pid !== process.pid) {
        const killed = await killTree(pid);
        result = { ok: killed, external: !alive, pid };
        if (!killed) {
          result.error = '无法结束占用端口的进程';
        }
      }
    }
    await this.refresh(true);
    return result;
  }

  async restart(id) {
    await this.stop(id);
    await delay(700);
    return this.start(id);
  }

  async startAll() {
    const results = {};
    results.gscore = await this.start('gscore');
    await delay(250);
    results.nonebot = await this.start('nonebot');
    return results;
  }

  async stopAllTerminals() {
    await this.terminals.stopAll();
  }

  async checkEnvironment() {
    const cfg = this.config.get();
    const checks = [];
    const push = (label, ok, detail, level = 'error') => {
      checks.push({ label, ok: Boolean(ok), detail, level: ok ? 'ok' : level });
    };

    push('GsCore 目录', isDir(cfg.paths.gscoreDir), cfg.paths.gscoreDir);
    push(
      'GsCore 虚拟环境',
      isDir(path.join(cfg.paths.gscoreDir, '.venv')),
      path.join(cfg.paths.gscoreDir, '.venv'),
      'warn'
    );
    push('NoneBot 目录', isDir(cfg.paths.nonebotDir), cfg.paths.nonebotDir);
    push(
      'NoneBot Python',
      isFile(path.join(cfg.paths.nonebotDir, '.venv', 'Scripts', 'python.exe')),
      path.join(cfg.paths.nonebotDir, '.venv', 'Scripts', 'python.exe')
    );

    let gscoreDataWritable = false;
    const gscoreData = path.join(cfg.paths.gscoreDir, 'data');
    try {
      fs.accessSync(gscoreData, fs.constants.W_OK);
      gscoreDataWritable = true;
    } catch {
      gscoreDataWritable = false;
    }
    push(
      'GsCore 数据目录可写',
      gscoreDataWritable,
      `${gscoreData}（低完整性/受限环境会拒绝写入日志）`,
      'warn'
    );

    const uv = await execFileAsync('where.exe', ['uv'], { timeout: 5000 });
    const uvPath = uv.ok ? uv.stdout.split(/\r?\n/).filter(Boolean)[0] || '' : '';
    push('uv 命令', Boolean(uvPath), uvPath || 'PATH 中未找到 uv');

    const [gscorePort, nonebotPort] = await Promise.all([
      probePort(cfg.ports.gscore),
      probePort(cfg.ports.nonebot),
    ]);
    push(`GsCore :${cfg.ports.gscore}`, gscorePort, cfg.urls.gscore, 'info');
    push(`NoneBot :${cfg.ports.nonebot}`, nonebotPort, `127.0.0.1:${cfg.ports.nonebot}`, 'info');

    return {
      checks,
      uvPath,
      bootstrapExists: isFile(this.config.getBootstrapPath()),
      timestamp: Date.now(),
    };
  }
}

module.exports = { ServiceManager };
