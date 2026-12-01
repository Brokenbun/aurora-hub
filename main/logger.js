'use strict';

const fs = require('fs');
const path = require('path');
const { ensureDir } = require('./utils');

class Logger {
  constructor(baseDir) {
    this.dir = path.join(baseDir, 'logs');
    ensureDir(this.dir);
    this.file = path.join(this.dir, 'main.log');
    this._rotate();
  }

  _rotate() {
    try {
      if (fs.existsSync(this.file) && fs.statSync(this.file).size > 2 * 1024 * 1024) {
        fs.renameSync(this.file, path.join(this.dir, 'main.old.log'));
      }
    } catch {
      /* ignore */
    }
  }

  _write(level, args) {
    const text = args
      .map((value) => {
        if (value instanceof Error) return value.stack || value.message;
        if (typeof value === 'string') return value;
        try {
          return JSON.stringify(value);
        } catch {
          return String(value);
        }
      })
      .join(' ');
    const line = `${new Date().toISOString()} [${level}] ${text}\n`;
    try {
      fs.appendFileSync(this.file, line, 'utf8');
    } catch {
      /* ignore */
    }
    if (level === 'ERROR') console.error(text);
    else if (process.env.AURORA_VERBOSE) console.log(text);
  }

  info(...args) {
    this._write('INFO', args);
  }

  warn(...args) {
    this._write('WARN', args);
  }

  error(...args) {
    this._write('ERROR', args);
  }
}

module.exports = { Logger };
