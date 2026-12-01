'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { AGY_CATALOG_HEADER } = require('./antigravity-models.js');
const exec = promisify(execFile);

function envValue(env, name) {
  return Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1] || '';
}

function resolveExe(name, manual, env, dirs = []) {
  const search = [...dirs, ...envValue(env, 'PATH').split(path.delimiter)].map((value) => value.trim().replace(/^"|"$/g, ''));
  const candidates = manual ? [manual] : search.filter(path.isAbsolute).map((dir) => path.join(dir, name));
  return candidates.find((file) => path.isAbsolute(file) && path.basename(file).toLowerCase() === name.toLowerCase()
    && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) || null;
}

function resolveAgy(env) {
  return resolveExe('agy.exe', '', env, [path.join(envValue(env, 'LOCALAPPDATA'), 'agy', 'bin')]);
}

function cleanEnvironment(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !/^(?:AGY_LLM_GATEWAY_|GPTPLUS_AGY_|ELECTRON_RUN_AS_NODE$)/i.test(key)));
}

function gatewayEnvironment(gateway, env, client = 'antigravity') {
  const state = gateway.getState();
  if (!state.running || !state.url) throw new Error('本地网关未运行');
  const token = /^Bearer (.+)$/.exec(gateway.authHeaders().Authorization || '')?.[1];
  if (!token) throw new Error('本地网关没有访问令牌');
  const url = new URL(client === 'orca' ? '/orca' : '/antigravity', state.url);
  // A gateway listening on all interfaces still connects locally from this machine.
  url.hostname = '127.0.0.1';
  const child = cleanEnvironment(env);
  for (const key of Object.keys(child)) if (key.toUpperCase() === 'NO_PROXY') delete child[key];
  return { ...child, AGY_LLM_GATEWAY_URL: url.href, AGY_LLM_GATEWAY_API_KEY: token,
    AGY_LLM_GATEWAY_WIRE_PROTOCOL: 'openai', AGY_LLM_GATEWAY_HEADERS: `${AGY_CATALOG_HEADER}: 1`,
    NO_PROXY: [envValue(env, 'NO_PROXY'), url.hostname].filter(Boolean).join(',') };
}

function powershell(env) {
  return path.join(envValue(env, 'SYSTEMROOT') || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function agyConfigDir(clientHome) {
  return path.join(clientHome, '.gemini', 'antigravity-cli');
}

function createAntigravityCli({ gateway, clientHome = os.homedir(), env = process.env, run = exec, resolve = resolveAgy } = {}) {
  let launched = null;
  const configDir = agyConfigDir(clientHome);
  async function status() {
    const executable = resolve(env);
    if (!executable) return { installed: false, configDir, error: '未找到 agy.exe；请安装 Antigravity CLI 或将其加入 PATH。' };
    let version = null;
    try {
      const { stdout } = await run(executable, ['--version', '--json'], { env: cleanEnvironment(env), windowsHide: true, timeout: 4000 });
      const value = stdout.trim();
      // Some versions accept --json but return a plain semver for --version.
      version = /^\d+\.\d+\.\d+[\w.+-]*$/.test(value) ? value : JSON.parse(value)?.version || null;
    } catch { /* executable is present even if version detection fails */ }
    let running = false;
    if (launched?.pid) {
      try { process.kill(launched.pid, 0); running = true; } catch { launched = null; }
    }
    return { installed: true, configDir, executable, version, running, pid: running ? launched.pid : null, gatewayMode: running && launched.gatewayMode };
  }
  async function launch({ cwd, gatewayMode, autoCompactThreshold }) {
    const executable = resolve(env);
    if (!executable) throw new Error('未找到 agy.exe；请先安装 Antigravity CLI');
    const child = gatewayMode ? gatewayEnvironment(gateway, env) : cleanEnvironment(env);
    if (gatewayMode) {
      const name = 'AGY_CLI_AUTO_COMPACT_OVERRIDE';
      for (const key of Object.keys(child)) if (key.toUpperCase() === name) delete child[key];
      if (autoCompactThreshold) child[name] = autoCompactThreshold;
    }
    try {
      const { stdout } = await run(powershell(env), ['-NoProfile', '-NonInteractive', '-Command',
        '(Start-Process -FilePath $env:GPTPLUS_AGY_EXE -WorkingDirectory (Get-Location).Path -PassThru -WindowStyle Normal -ErrorAction Stop).Id'],
      { cwd, env: { ...child, GPTPLUS_AGY_EXE: executable }, windowsHide: true, timeout: 10000 });
      const pid = Number(stdout.trim());
      if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('no pid');
      launched = { pid, gatewayMode };
      return { ok: true, ...launched };
    } catch { throw new Error('无法启动 Antigravity CLI；请确认所选目录与 agy.exe 可访问'); }
  }
  return { status, launch };
}

module.exports = { createAntigravityCli, agyConfigDir, gatewayEnvironment, cleanEnvironment, envValue, resolveExe, powershell };
