'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const failures = [];

function walk(dir, extension, output = []) {
  if (!fs.existsSync(dir)) return output;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'vendor') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, extension, output);
    } else if (entry.isFile() && entry.name.endsWith(extension)) {
      output.push(full);
    }
  }
  return output;
}

const jsFiles = [
  ...walk(path.join(root, 'main'), '.js'),
  ...walk(path.join(root, 'renderer'), '.js'),
  ...walk(path.join(root, 'scripts'), '.js'),
];

for (const file of jsFiles) {
  const result = spawnSync(process.execPath, ['--check', file], {
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    failures.push(`syntax: ${path.relative(root, file)}`);
  }
}

for (const file of ['package.json', 'package-lock.json']) {
  const full = path.join(root, file);
  if (!fs.existsSync(full)) {
    failures.push(`missing: ${file}`);
    continue;
  }
  try {
    JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch (error) {
    failures.push(`invalid JSON: ${file} (${error.message})`);
  }
}

const forbidden = /BrokenBread|deepseek-harness|NapCat|SakuraFrp|6099/i;
const textFiles = [
  ...walk(path.join(root, 'main'), '.js'),
  path.join(root, 'renderer', 'app.js'),
  path.join(root, 'renderer', 'styles.css'),
  path.join(root, 'renderer', 'index.html'),
  path.join(root, 'README.md'),
  path.join(root, 'package.json'),
  ...walk(path.join(root, 'scripts'), '.js'),
].filter((file) => fs.existsSync(file) && path.basename(file) !== 'check.js');

for (const file of textFiles) {
  const content = fs.readFileSync(file, 'utf8');
  if (forbidden.test(content)) {
    failures.push(`personal/legacy reference: ${path.relative(root, file)}`);
  }
}

if (failures.length) {
  console.error('Aurora Hub checks failed:\n');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(`Checked ${jsFiles.length} JavaScript files, JSON manifests and personal references.`);
