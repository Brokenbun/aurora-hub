'use strict';

const net = require('net');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function exists(target) {
  try {
    return fs.existsSync(target);
  } catch {
    return false;
  }
}

function isDir(target) {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function isFile(target) {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

/**
 * Best-effort TCP probe. Resolves true when something accepts a connection.
 */
function probePort(port, host = '127.0.0.1', timeout = 800) {
  const numeric = Number(port);
  if (!Number.isInteger(numeric) || numeric <= 0 || numeric > 65535) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    let settled = false;
    const socket = new net.Socket();
    const finish = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    try {
      socket.connect(numeric, host);
    } catch {
      finish(false);
    }
  });
}

function execFileAsync(file, args, options = {}) {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        windowsHide: true,
        timeout: options.timeout || 12000,
        maxBuffer: 1024 * 1024 * 8,
        encoding: 'utf8',
        cwd: options.cwd,
      },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          code: error && typeof error.code === 'number' ? error.code : error ? 1 : 0,
          stdout: stdout || '',
          stderr: stderr || '',
          error: error ? error.message : null,
        });
      }
    );
  });
}

/**
 * Resolve true as soon as an HTTP response (any status) is received.
 * Used to confirm that the GsCore FastAPI app is actually serving.
 */
function probeHttp(url, timeout = 1500) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let request;
    try {
      request = http.get(String(url), { timeout }, (response) => {
        response.resume();
        finish(true);
      });
    } catch {
      finish(false);
      return;
    }
    request.once('timeout', () => {
      request.destroy();
      finish(false);
    });
    request.once('error', () => finish(false));
  });
}

let tasklistCache = { at: 0, promise: null };

/**
 * Returns a Map<lowercase image name, number[]>.
 * Cached for a short time so multiple callers do not spawn tasklist repeatedly.
 */
function tasklistSnapshot(maxAge = 1200) {
  const now = Date.now();
  if (tasklistCache.promise && now - tasklistCache.at < maxAge) {
    return tasklistCache.promise;
  }
  tasklistCache.at = now;
  tasklistCache.promise = execFileAsync('tasklist.exe', ['/FO', 'CSV', '/NH'], {
    timeout: 8000,
  }).then((result) => {
    const map = new Map();
    if (!result.ok) return map;
    for (const line of result.stdout.split(/\r?\n/)) {
      const match = /^"([^"]+)","(\d+)"/.exec(line);
      if (!match) continue;
      const name = match[1].toLowerCase();
      const pid = Number(match[2]);
      if (!map.has(name)) map.set(name, []);
      map.get(name).push(pid);
    }
    return map;
  });
  return tasklistCache.promise;
}

function findPids(snapshot, imageName) {
  if (!snapshot) return [];
  return snapshot.get(String(imageName).toLowerCase()) || [];
}

async function killTree(pid) {
  if (!pid) return false;
  const result = await execFileAsync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
    timeout: 10000,
  });
  return result.ok;
}

async function killImage(imageName) {
  const result = await execFileAsync('taskkill.exe', ['/IM', imageName, '/T', '/F'], {
    timeout: 10000,
  });
  return result.ok;
}

/** Find the PID listening on a local TCP port (LISTENING only). */
async function findPortPid(port) {
  const numeric = Number(port);
  if (!Number.isInteger(numeric)) return null;
  const result = await execFileAsync('netstat.exe', ['-ano', '-p', 'tcp'], { timeout: 12000 });
  if (!result.ok) return null;
  for (const line of result.stdout.split(/\r?\n/)) {
    const match = /^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line);
    if (match && Number(match[1]) === numeric) return Number(match[2]);
  }
  return null;
}

/**
 * Build a clean environment for child services. The DSH host injects
 * ELECTRON_RUN_AS_NODE into agent shells; it must never leak into terminals.
 */
function cleanEnv(extra = {}) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  delete env.ELECTRON_ENABLE_LOGGING;
  delete env.NODE_OPTIONS;
  Object.assign(env, {
    PYTHONUTF8: '1',
    PYTHONUNBUFFERED: '1',
    PYTHONIOENCODING: 'utf-8',
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    FORCE_COLOR: '1',
    CLICOLOR_FORCE: '1',
  });
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete env[key];
    else env[key] = String(value);
  }
  return env;
}

function formatError(error) {
  if (!error) return '未知错误';
  if (typeof error === 'string') return error;
  return error.message || String(error);
}

function fileSize(target) {
  try {
    return fs.statSync(target).size;
  } catch {
    return 0;
  }
}

function ensureDir(target) {
  try {
    fs.mkdirSync(target, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function stripAnsi(input) {
  // eslint-disable-next-line no-control-regex
  return String(input || '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
}

module.exports = {
  clamp,
  cleanEnv,
  delay,
  ensureDir,
  execFileAsync,
  exists,
  fileSize,
  findPids,
  findPortPid,
  formatError,
  isDir,
  isFile,
  killImage,
  killTree,
  probeHttp,
  probePort,
  stripAnsi,
  tasklistSnapshot,
};
