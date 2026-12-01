'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { ensureDir, exists, isDir, isFile } = require('./utils');

const DEFAULT_CONFIG = {
  version: 2,
  paths: {
    gscoreDir: path.join(os.homedir(), 'gsuid_core'),
    nonebotDir: path.join(os.homedir(), 'awesome-bot'),
  },
  urls: {
    gscore: 'http://localhost:8765/app/#/home',
  },
  ports: {
    gscore: 8765,
    nonebot: 8080,
  },
  commands: {
    gscore: 'uv run core',
    nonebot: '"{nonebotPython}" "{bootstrap}"',
  },
  autoStart: {
    gscore: false,
    nonebot: false,
  },
  behavior: {
    tray: true,
    closeToTray: false,
    stopTerminalsOnExit: true,
  },
  window: {
    width: 1460,
    height: 920,
    x: null,
    y: null,
    maximized: false,
  },
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function merge(base, patch) {
  if (patch === null || patch === undefined) return base;
  if (typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const output = Array.isArray(base) ? [] : { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      base &&
      typeof base[key] === 'object' &&
      base[key] !== null &&
      !Array.isArray(base[key])
    ) {
      output[key] = merge(base[key], value);
    } else {
      output[key] = value;
    }
  }
  return output;
}

/**
 * Keep only the modules that still exist. This also drops legacy config keys
 * from the removed modules instead of carrying them forward forever.
 */
function sanitize(raw) {
  const output = clone(DEFAULT_CONFIG);
  if (!raw || typeof raw !== 'object') return output;
  for (const section of ['paths', 'urls', 'ports', 'commands', 'autoStart', 'behavior']) {
    if (raw[section] && typeof raw[section] === 'object') {
      for (const key of Object.keys(DEFAULT_CONFIG[section])) {
        if (raw[section][key] !== undefined) output[section][key] = raw[section][key];
      }
    }
  }
  if (raw.window && typeof raw.window === 'object') {
    output.window = { ...output.window, ...raw.window };
  }
  return output;
}

class ConfigStore {
  constructor(userDataDir) {
    this.userDataDir = userDataDir;
    this.file = path.join(userDataDir, 'config.json');
    this.bootstrapDir = path.join(userDataDir, 'runtime');
    this.bootstrapFile = path.join(this.bootstrapDir, 'nonebot_bootstrap.py');
    ensureDir(userDataDir);
    ensureDir(this.bootstrapDir);
    this.data = this._load();
    this.save();
  }

  _load() {
    try {
      if (fs.existsSync(this.file)) {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        return sanitize(raw);
      }
    } catch {
      /* fall through to defaults */
    }
    return clone(DEFAULT_CONFIG);
  }

  get() {
    return clone(this.data);
  }

  save() {
    try {
      const temp = `${this.file}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(temp, this.file);
      return true;
    } catch {
      return false;
    }
  }

  update(patch) {
    this.data = sanitize(merge(this.data, patch));
    this.data.version = DEFAULT_CONFIG.version;
    this.save();
    return this.get();
  }

  reset() {
    this.data = clone(DEFAULT_CONFIG);
    this.save();
    return this.get();
  }

  getBootstrapPath() {
    return this.bootstrapFile;
  }

  ensureBootstrap() {
    ensureDir(this.bootstrapDir);
    const source = path.join(__dirname, '..', 'py', 'nonebot_bootstrap.py');
    try {
      if (fs.existsSync(source)) {
        const content = fs.readFileSync(source, 'utf8');
        const current = fs.existsSync(this.bootstrapFile)
          ? fs.readFileSync(this.bootstrapFile, 'utf8')
          : null;
        if (current !== content) fs.writeFileSync(this.bootstrapFile, content, 'utf8');
        return true;
      }
    } catch {
      /* handled below */
    }
    return isFile(this.bootstrapFile);
  }

  resolveCommand(id) {
    const cfg = this.data;
    const vars = {
      '{gscoreDir}': cfg.paths.gscoreDir,
      '{nonebotDir}': cfg.paths.nonebotDir,
      '{nonebotPython}': path.join(cfg.paths.nonebotDir, '.venv', 'Scripts', 'python.exe'),
      '{bootstrap}': this.bootstrapFile,
      '{userData}': this.userDataDir,
    };
    let command = id === 'gscore' ? cfg.commands.gscore : cfg.commands.nonebot;
    for (const [token, value] of Object.entries(vars)) {
      command = command.split(token).join(value);
    }
    return command;
  }

  publicConfig() {
    const cfg = this.get();
    return {
      ...cfg,
      resolvedCommands: {
        gscore: this.resolveCommand('gscore'),
        nonebot: this.resolveCommand('nonebot'),
      },
      bootstrapPath: this.bootstrapFile,
      pathsExist: {
        gscoreDir: isDir(cfg.paths.gscoreDir),
        nonebotDir: isDir(cfg.paths.nonebotDir),
        nonebotPython: isFile(
          path.join(cfg.paths.nonebotDir, '.venv', 'Scripts', 'python.exe')
        ),
      },
      exists: exists(this.file),
    };
  }
}

module.exports = { ConfigStore, DEFAULT_CONFIG };
