'use strict';

const fs = require('fs');
const path = require('path');
const {
  cleanEnv,
  delay,
  findPortPid,
  formatError,
  isDir,
  killTree,
  probePort,
} = require('./utils');

let pty = null;
let ptyLoadError = null;
try {
  pty = require('@homebridge/node-pty-prebuilt-multiarch');
} catch (error) {
  ptyLoadError = formatError(error);
}

const MAX_BUFFER = 700 * 1024;
const LABELS = { gscore: 'GsCore', nonebot: 'NoneBot' };

function splitCommandLine(input) {
  const parts = [];
  let current = '';
  let quote = null;
  let hasToken = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      hasToken = true;
      continue;
    }
    if (char === ' ' || char === '\t') {
      if (hasToken) {
        parts.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += char;
    hasToken = true;
  }
  if (hasToken) parts.push(current);
  return parts;
}

function isRunnableFile(candidate) {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function resolveExecutable(token, cwd) {
  if (!token) return null;
  const extensions = ['', '.exe'];
  const pathLike = /[\\/]/.test(token) || /^[A-Za-z]:/.test(token);
  if (pathLike) {
    const absolute = path.isAbsolute(token) ? token : path.resolve(cwd, token);
    for (const extension of extensions) {
      const candidate = absolute.toLowerCase().endsWith('.exe') ? absolute : absolute + extension;
      if (isRunnableFile(candidate)) return candidate;
    }
    return null;
  }
  const dirs = String(process.env.PATH || '').split(';').filter(Boolean);
  for (const extension of extensions) {
    for (const dir of dirs) {
      const candidate = path.join(dir, token + extension);
      if (isRunnableFile(candidate)) return candidate;
    }
  }
  return null;
}

function buildLaunch(command, cwd) {
  const trimmed = String(command || '').trim();
  if (!trimmed) return null;
  const needsShell = /[&|<>^%]/.test(trimmed);
  if (!needsShell) {
    const parts = splitCommandLine(trimmed);
    const executable = resolveExecutable(parts[0], cwd);
    if (executable && !/\.(cmd|bat)$/i.test(executable)) {
      return { args: parts.slice(1), direct: executable };
    }
  }
  return { shell: true };
}

class TerminalManager {
  constructor({ config, logger, onData, onState }) {
    this.config = config;
    this.logger = logger;
    this.onData = onData || (() => {});
    this.onState = onState || (() => {});
    this.sessions = new Map();
    this.available = Boolean(pty);
    this.loadError = ptyLoadError;
    for (const id of ['gscore', 'nonebot']) {
      this.sessions.set(id, this._blank(id));
    }
  }

  _blank(id) {
    return {
      id,
      label: LABELS[id] || id,
      state: 'idle',
      pid: null,
      cols: 120,
      rows: 30,
      command: '',
      cwd: '',
      startedAt: null,
      exitCode: null,
      error: null,
      buffer: '',
      pty: null,
      pending: '',
      flushTimer: null,
      stopTimer: null,
    };
  }

  _public(session) {
    return {
      id: session.id,
      label: session.label,
      state: session.state,
      pid: session.pid,
      cols: session.cols,
      rows: session.rows,
      command: session.command,
      cwd: session.cwd,
      startedAt: session.startedAt,
      exitCode: session.exitCode,
      error: session.error,
      hasBuffer: session.buffer.length > 0,
    };
  }

  snapshot() {
    const output = {};
    for (const [id, session] of this.sessions) output[id] = this._public(session);
    return output;
  }

  get(id) {
    return this.sessions.get(id);
  }

  state(id) {
    const session = this.sessions.get(id);
    return session ? this._public(session) : null;
  }

  buffer(id) {
    const session = this.sessions.get(id);
    return session ? session.buffer : '';
  }

  _emitState(session) {
    this.onState(session.id, this._public(session));
  }

  _append(session, data, { flush = false } = {}) {
    if (!data) return;
    session.buffer += data;
    if (session.buffer.length > MAX_BUFFER) {
      session.buffer = session.buffer.slice(session.buffer.length - MAX_BUFFER);
    }
    session.pending += data;
    if (flush) {
      this._flush(session);
      return;
    }
    if (session.flushTimer) return;
    session.flushTimer = setTimeout(() => this._flush(session), 16);
  }

  _flush(session) {
    if (session.flushTimer) {
      clearTimeout(session.flushTimer);
      session.flushTimer = null;
    }
    if (!session.pending) return;
    const chunk = session.pending;
    session.pending = '';
    this.onData(session.id, chunk);
  }

  _banner(session, text) {
    this._append(session, `\r\n\u001b[38;2;94;234;212m[星枢]\u001b[0m ${text}\r\n`);
  }

  /**
   * GsCore is always launched exactly like the user's cmd flow:
   *   cd /d "<gsuid_core>"
   *   uv run core
   * A temporary .cmd file keeps cmd.exe quoting predictable.
   */
  _writeShellScript(id, cwd, command) {
    const dir = path.join(this.config.userDataDir, 'runtime');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `terminal-${id}.cmd`);
    const safeCwd = String(cwd).replace(/"/g, '');
    const content = `@echo off\r\nchcp 65001>nul\r\ncd /d "${safeCwd}"\r\n${command}\r\n`;
    fs.writeFileSync(file, content, 'utf8');
    return file;
  }

  _resolveSpec(id) {
    const cfg = this.config.get();
    if (id === 'gscore') {
      return {
        command: this.config.resolveCommand('gscore'),
        cwd: cfg.paths.gscoreDir,
        label: 'GsCore',
        forceShell: true,
      };
    }
    if (id === 'nonebot') {
      return {
        command: this.config.resolveCommand('nonebot'),
        cwd: cfg.paths.nonebotDir,
        label: 'NoneBot',
        forceShell: false,
      };
    }
    return null;
  }

  start(id) {
    const session = this.sessions.get(id);
    if (!session) return { ok: false, error: '未知终端会话' };
    if (!this.available) {
      const message = `PTY 组件不可用：${this.loadError || '未知原因'}`;
      session.state = 'error';
      session.error = message;
      this._banner(session, message);
      this._emitState(session);
      return { ok: false, error: message };
    }
    if (session.pty) return { ok: true, already: true, state: this._public(session) };
    clearTimeout(session.stopTimer);
    session.stopTimer = null;

    const spec = this._resolveSpec(id);
    if (!spec) {
      const message = '未知服务';
      session.state = 'error';
      session.error = message;
      this._emitState(session);
      return { ok: false, error: message };
    }
    if (!isDir(spec.cwd)) {
      const message = `工作目录不存在：${spec.cwd}`;
      session.state = 'error';
      session.error = message;
      session.command = spec.command;
      session.cwd = spec.cwd;
      this._banner(session, message);
      this._emitState(session);
      return { ok: false, error: message };
    }

    session.state = 'starting';
    session.command = spec.command;
    session.cwd = spec.cwd;
    session.error = null;
    session.exitCode = null;
    session.startedAt = Date.now();
    session.pid = null;
    this._banner(session, `启动 ${spec.label} · ${spec.cwd}`);
    this._emitState(session);

    try {
      const launch = spec.forceShell ? { shell: true } : buildLaunch(spec.command, spec.cwd) || { shell: true };
      const uvCacheDir = path.join(this.config.userDataDir, 'uv-cache');
      try {
        fs.mkdirSync(uvCacheDir, { recursive: true });
      } catch {
        /* uv will report its own error */
      }
      const spawnOptions = {
        name: 'xterm-256color',
        cols: session.cols,
        rows: session.rows,
        cwd: spec.cwd,
        env: cleanEnv({
          AURORA_NONEBOT_DIR: this.config.get().paths.nonebotDir,
          AURORA_GSCORE_DIR: this.config.get().paths.gscoreDir,
          UV_CACHE_DIR: uvCacheDir,
          UV_LINK_MODE: 'copy',
        }),
        conptyInheritCursor: false,
        useConptyDll: false,
      };
      let child;
      if (launch.shell) {
        const script = this._writeShellScript(id, spec.cwd, spec.command);
        child = pty.spawn('cmd.exe', ['/d', '/s', '/c', script], spawnOptions);
      } else {
        try {
          child = pty.spawn(launch.direct, launch.args, spawnOptions);
        } catch (directError) {
          this.logger.warn('direct spawn failed, retrying via cmd', launch.direct, directError.message);
          const script = this._writeShellScript(id, spec.cwd, spec.command);
          child = pty.spawn('cmd.exe', ['/d', '/s', '/c', script], spawnOptions);
        }
      }
      session.pty = child;
      session.state = 'running';
      this._emitState(session);

      child.onData((data) => {
        if (child.pid && child.pid !== session.pid) {
          session.pid = child.pid;
          this._emitState(session);
        }
        this._append(session, data);
      });

      child.onExit(({ exitCode }) => {
        this._flush(session);
        session.exitCode = typeof exitCode === 'number' ? exitCode : null;
        session.pty = null;
        session.pid = null;
        if (session.state !== 'stopping') {
          session.state = 'exited';
          this._banner(
            session,
            `${spec.label} 已退出（代码 ${session.exitCode ?? '未知'}）`
          );
        } else {
          session.state = 'idle';
          this._banner(session, `${spec.label} 已停止`);
        }
        this._emitState(session);
      });

      if (child.pid) {
        session.pid = child.pid;
        this._emitState(session);
      }
      return { ok: true, state: this._public(session) };
    } catch (error) {
      const message = formatError(error);
      session.state = 'error';
      session.error = message;
      session.pty = null;
      this._banner(session, `启动失败：${message}`);
      this._emitState(session);
      this.logger.error('terminal start failed', id, message);
      return { ok: false, error: message };
    }
  }

  write(id, data) {
    const session = this.sessions.get(id);
    if (!session || !session.pty || typeof data !== 'string') return false;
    try {
      session.pty.write(data);
      return true;
    } catch {
      return false;
    }
  }

  resize(id, cols, rows) {
    const session = this.sessions.get(id);
    if (!session) return false;
    const safeCols = Math.max(20, Math.min(500, Number(cols) || 120));
    const safeRows = Math.max(5, Math.min(300, Number(rows) || 30));
    session.cols = safeCols;
    session.rows = safeRows;
    if (!session.pty) return false;
    try {
      session.pty.resize(safeCols, safeRows);
      return true;
    } catch {
      return false;
    }
  }

  clear(id) {
    const session = this.sessions.get(id);
    if (!session) return;
    session.buffer = '';
    session.pending = '';
  }

  async stop(id) {
    const session = this.sessions.get(id);
    if (!session) return { ok: false, error: '未知终端会话' };
    if (!session.pty) {
      session.state = 'idle';
      this._emitState(session);
      return { ok: true };
    }
    session.state = 'stopping';
    this._emitState(session);
    const child = session.pty;
    const pid = session.pid || child.pid;
    try {
      child.kill();
    } catch {
      /* ignore */
    }
    clearTimeout(session.stopTimer);
    session.stopTimer = setTimeout(async () => {
      if (pid) await killTree(pid);
      if (id === 'gscore' || id === 'nonebot') {
        const port = this.config.get().ports[id];
        if (await probePort(port)) {
          const owner = await findPortPid(port);
          if (owner && owner !== process.pid) await killTree(owner);
        }
      }
      if (session.state === 'stopping') {
        session.pty = null;
        session.pid = null;
        session.state = 'idle';
        this._banner(session, `${session.label} 已强制停止`);
        this._emitState(session);
      }
    }, 1200);
    return { ok: true };
  }

  async restart(id) {
    await this.stop(id);
    await delay(650);
    return this.start(id);
  }

  async stopAll() {
    const tasks = [];
    for (const [id, session] of this.sessions) {
      if (session.pty) tasks.push(this.stop(id));
    }
    if (!tasks.length) return;
    await Promise.all(tasks);
    await delay(1600);
  }
}

module.exports = { TerminalManager };
