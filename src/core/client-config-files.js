'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parse } = require('./vendor/smol-toml.cjs');

const LIMIT = 2 * 1024 * 1024;

function validateConfig(kind, text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > LIMIT) throw new Error('配置文本无效或超过 2 MiB');
  const body = text.replace(/^\uFEFF/, '');
  if (kind === 'text') return null;
  try {
    if (kind === 'toml') return parse(body);
    const value = JSON.parse(body);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Not an object');
    return value;
  } catch (error) {
    // Parser diagnostics may contain the original line, including credentials.
    const line = kind === 'toml' && Number.isInteger(error.line) ? `（第 ${error.line} 行）` : '';
    throw new Error(`${kind.toUpperCase()} 语法无效${line}；JSON 配置必须是对象`);
  }
}

function safePath(file) {
  for (let current = file; ; current = path.dirname(current)) {
    const info = fs.lstatSync(current, { throwIfNoEntry: false });
    if (info?.isSymbolicLink()) throw new Error('不支持对符号链接或目录联接写入配置');
    if (current === path.dirname(current)) break;
  }
}

function atomicWrite(file, text) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, `.${path.basename(file)}.${crypto.randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temp, text, { encoding: 'utf8', flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function readSmall(file, limit = LIMIT) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.size > limit) throw new Error('配置不是普通文件或超过大小上限');
  return fs.readFileSync(file, 'utf8');
}

function createConfigFiles(root) {
  function file(target, filename, kind) {
    if (!['codex', 'antigravity', 'orca'].includes(target)) throw new Error('不支持的配置备份类别');
    const fullPath = path.resolve(filename);
    const key = crypto.createHash('sha256').update(process.platform === 'win32' ? fullPath.toLowerCase() : fullPath).digest('hex').slice(0, 20);
    const dir = path.join(root, target, `${path.basename(fullPath)}-${key}`);
    const idPattern = /^\d{8}T\d{9}Z-[0-9a-f-]{36}$/;

    function read() {
      safePath(fullPath);
      const content = readSmall(fullPath);
      const exists = content !== null;
      const text = content ?? (kind === 'json' ? '{}\n' : '');
      const revision = crypto.createHash('sha256').update(`${key}:${Number(exists)}:${text}`).digest('hex');
      return { path: fullPath, text, exists, revision };
    }
    function list() {
      safePath(dir);
      if (!fs.existsSync(dir)) return [];
      return fs.readdirSync(dir, { withFileTypes: true })
        .filter((item) => item.isFile() && item.name.endsWith('.json') && idPattern.test(item.name.slice(0, -5)))
        .map((item) => ({ id: item.name.slice(0, -5), at: fs.statSync(path.join(dir, item.name)).mtimeMs }))
        .sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
    }
    function snapshot(current = read(), meta = null) {
      safePath(dir);
      const previous = list();
      const now = new Date(Math.max(Date.now(), Math.ceil(previous[0]?.at || 0) + 1));
      const id = now.toISOString().replace(/[-:.]/g, '') + '-' + crypto.randomUUID();
      const dest = path.join(dir, `${id}.json`);
      atomicWrite(dest, JSON.stringify({ exists: current.exists, text: current.text, meta }));
      fs.utimesSync(dest, now, now);
      for (const item of previous.slice(9)) fs.rmSync(path.join(dir, `${item.id}.json`));
      return dest;
    }
    function checkRevision(current, revision) {
      if (revision !== current.revision) throw new Error('配置已更改；请重新读取后再保存或恢复');
    }
    function save(text, revision, meta = null) {
      validateConfig(kind, text);
      const current = read();
      checkRevision(current, revision);
      if (current.exists && text === current.text) return current;
      snapshot(current, meta);
      checkRevision(read(), revision);
      atomicWrite(fullPath, text);
      return read();
    }
    function restore(id, revision, meta = null) {
      if (typeof id !== 'string' || !list().some((item) => item.id === id)) throw new Error('找不到选定的配置备份');
      const backupFile = path.join(dir, `${id}.json`);
      safePath(backupFile);
      const previous = JSON.parse(readSmall(backupFile, LIMIT * 8));
      if (typeof previous?.exists !== 'boolean') throw new Error('备份格式无效');
      if (previous.exists) validateConfig(kind, previous.text);
      const current = read();
      checkRevision(current, revision);
      snapshot(current, meta);
      checkRevision(read(), revision);
      if (previous.exists) atomicWrite(fullPath, previous.text);
      else fs.rmSync(fullPath, { force: true });
      return { ...read(), meta: previous.meta ?? null };
    }
    return { read, list, snapshot, save, restore };
  }
  return { file };
}

module.exports = { atomicWrite, validateConfig, createConfigFiles };
