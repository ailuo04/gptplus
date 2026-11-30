'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { validateConfig } = require('./client-config-files.js');

const DOCUMENTS = Object.freeze({ 'GEMINI.md': 'text', 'AGENTS.md': 'text', 'hooks.json': 'json', 'mcp_config.json': 'json' });

function createClientConfig({ files, codexFile, home }) {
  const gemini = path.join(home, '.gemini');
  const settings = files.file('antigravity', path.join(gemini, 'antigravity-cli', 'settings.json'), 'json');
  const global = path.join(gemini, 'config');
  function configDir(workspace) { return workspace ? path.join(workspace, '.agents') : global; }
  function document(name, workspace) {
    if (name === 'settings.json' && !workspace) return settings;
    if (!Object.hasOwn(DOCUMENTS, name)) throw new Error('不支持的 Antigravity 配置文件');
    return files.file('antigravity', path.join(configDir(workspace), name), DOCUMENTS[name]);
  }
  function describe(file) { return { ...file.read(), backups: file.list() }; }
  function codexPreview() {
    const current = describe(codexFile);
    try {
      const cfg = validateConfig('toml', current.text);
      const mcp = Object.entries(cfg.mcp_servers || {}).map(([name, entry]) => ({ name,
        transport: entry?.command ? 'STDIO' : entry?.url ? 'HTTP' : '—', enabled: entry?.enabled !== false }));
      return { ...current, mcp, valid: true };
    } catch (error) { return { ...current, valid: false, error: error.message, mcp: [] }; }
  }
  function skills(workspace) {
    // Resolve via a managed read first, so symlinked profile/workspace folders are refused.
    document('GEMINI.md', workspace).read();
    const dir = path.join(configDir(workspace), 'skills');
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()
      && fs.lstatSync(path.join(dir, entry.name, 'SKILL.md'), { throwIfNoEntry: false })?.isFile()).map((entry) => entry.name).sort();
  }
  function syncMcp(workspace, revision) {
    const source = validateConfig('toml', codexFile.read().text).mcp_servers || {};
    const file = document('mcp_config.json', workspace);
    const current = file.read();
    if (current.revision !== revision) throw new Error('MCP 配置已更改；请重新读取后再同步');
    const target = validateConfig('json', current.text);
    if (Object.hasOwn(target, 'mcpServers') && (!target.mcpServers || typeof target.mcpServers !== 'object' || Array.isArray(target.mcpServers))) {
      throw new Error('mcpServers 必须是对象，未修改配置');
    }
    const merged = { ...target.mcpServers };
    const skipped = [];
    let added = 0;
    for (const [name, entry] of Object.entries(source)) {
      // Never copy bearer credentials or silently change the auth/permission semantics.
      if (!entry || typeof entry !== 'object' || entry.enabled === false || Object.hasOwn(merged, name)
        || Object.keys(entry).some((key) => !['command', 'args', 'cwd', 'enabled'].includes(key)) || typeof entry.command !== 'string') {
        skipped.push(name); continue;
      }
      Object.defineProperty(merged, name, { enumerable: true, value: { command: entry.command,
        ...(Array.isArray(entry.args) ? { args: entry.args } : {}), ...(typeof entry.cwd === 'string' ? { cwd: entry.cwd } : {}) } });
      added++;
    }
    if (added) file.save(JSON.stringify({ ...target, mcpServers: merged }, null, 2) + '\n', revision);
    return { ...describe(file), added, skipped };
  }
  return { describe, document, codexPreview, skills, syncMcp };
}

module.exports = { createClientConfig };
