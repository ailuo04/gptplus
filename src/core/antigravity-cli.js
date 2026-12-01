'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { AGY_CATALOG_HEADER } = require('./antigravity-models.js');
const { atomicWrite } = require('./client-config-files.js');
const exec = promisify(execFile);
const LOOPBACK = '127.0.0.1';
const AUTO_COMPACT = 'AGY_CLI_AUTO_COMPACT_OVERRIDE';
const GATEWAY_URL = 'AGY_LLM_GATEWAY_URL';
const USER_ENV_KEYS = [GATEWAY_URL, 'AGY_LLM_GATEWAY_API_KEY', 'AGY_LLM_GATEWAY_WIRE_PROTOCOL',
  'AGY_LLM_GATEWAY_HEADERS', AUTO_COMPACT, 'NO_PROXY'];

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
  url.hostname = LOOPBACK;
  const child = cleanEnvironment(env);
  for (const key of Object.keys(child)) if (key.toUpperCase() === 'NO_PROXY') delete child[key];
  return { ...child, ...gatewayVariables(url.href, token), NO_PROXY: withLoopback(envValue(env, 'NO_PROXY')) };
}

function powershell(env) {
  return path.join(envValue(env, 'SYSTEMROOT') || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function agyConfigDir(clientHome) {
  return path.join(clientHome, '.gemini', 'antigravity-cli');
}

function gatewayVariables(url, token) {
  return { [GATEWAY_URL]: url, AGY_LLM_GATEWAY_API_KEY: token, AGY_LLM_GATEWAY_WIRE_PROTOCOL: 'openai',
    AGY_LLM_GATEWAY_HEADERS: `${AGY_CATALOG_HEADER}: 1` };
}

function withLoopback(value) {
  return value?.split(',').some((item) => item.trim() === LOOPBACK) ? value : [value, LOOPBACK].filter(Boolean).join(',');
}

function restoreNoProxy(current, original) {
  const injected = withLoopback(original);
  if (current === injected) return original;
  if (injected === original || current === null) return current;
  // Preserve user edits made after enabling; remove only our single contribution.
  const entries = current.split(',');
  const index = entries.findLastIndex((item) => item.trim() === LOOPBACK);
  if (index !== -1) entries.splice(index, 1);
  return entries.length ? entries.join(',') : original === '' ? '' : null;
}

// Only the explicitly opted-in Windows app should access the host registry.
function createWindowsUserEnv({ allowSystemUserEnv, env, run }) {
  if (!allowSystemUserEnv || process.platform !== 'win32' || Object.hasOwn(process.env, 'GPTPLUS_SMOKE_DIR')
    || Object.hasOwn(env, 'GPTPLUS_SMOKE_DIR') || process.env.NODE_TEST_CONTEXT
    || process.argv.some((arg) => arg === '--smoke-dump' || arg === '--smoke-shot')) return null;

  const names = USER_ENV_KEYS.map((key) => `'${key}'`).join(',');
  const read = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$root = [Microsoft.Win32.Registry]::CurrentUser
$keys = @(${names})
$values = @{}
$kinds = @{}
$key = $root.OpenSubKey('Environment')
if ($null -ne $key) {
  try {
    foreach ($name in $keys) {
      if ($key.GetValueNames() -notcontains $name) { continue }
      $kind = $key.GetValueKind($name).ToString()
      if ($kind -notin @('String', 'ExpandString')) { throw 'Unexpected registry value type' }
      $values[$name] = $key.GetValue($name, $null, 'DoNotExpandEnvironmentNames')
      $kinds[$name] = $kind
    }
  } finally { $key.Dispose() }
}
`;
  async function invoke(script, label, payload) {
    try {
      const child = cleanEnvironment(env);
      if (payload) child.GPTPLUS_AGY_ENV_PATCH = JSON.stringify(payload);
      const { stdout } = await run(powershell(env), ['-NoProfile', '-NonInteractive', '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64')], { env: child, windowsHide: true, timeout: 15000 });
      return stdout;
    } catch { throw new Error(`无法${label} Windows 当前用户环境变量`); }
  }
  async function readAll() {
    const json = await invoke(read + '@{values=$values; kinds=$kinds} | ConvertTo-Json -Compress', '读取');
    try { return JSON.parse(json); }
    catch { throw new Error('无法解析 Windows 当前用户环境变量'); }
  }
  return {
    readAll,
    async applyPatch(values, kinds, expected) {
      const script = read + String.raw`
$request = ConvertFrom-Json -InputObject $env:GPTPLUS_AGY_ENV_PATCH
Add-Type -Name UserEnvironment -Namespace GptPlus -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr window, uint msg, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);'
$key = $root.CreateSubKey('Environment')
$written = @()
try {
  foreach ($entry in $request.values.PSObject.Properties) {
    $name = $entry.Name
    if ($keys -notcontains $name) { throw 'Unmanaged variable' }
    $current = $key.GetValue($name, $null, 'DoNotExpandEnvironmentNames')
    if ($current -cne $request.expected.$name) { throw 'User environment changed during synchronization' }
  }
  foreach ($entry in $request.values.PSObject.Properties) {
    $name = $entry.Name
    $written += $name
    $kind = $request.kinds.$name
    if ($null -eq $entry.Value) { $key.DeleteValue($name, $false) }
    else { $key.SetValue($name, $entry.Value, $(if ($kind) { $kind } else { 'String' })) }
  }
} catch {
  foreach ($name in $written) {
    if ($values.ContainsKey($name)) { $key.SetValue($name, $values[$name], $kinds[$name]) }
    else { $key.DeleteValue($name, $false) }
  }
  throw
} finally { $key.Dispose() }
$result = [UIntPtr]::Zero
[void][GptPlus.UserEnvironment]::SendMessageTimeout([IntPtr]0xffff, 0x1a, [UIntPtr]::Zero, 'Environment', 2, 2000, [ref]$result)
`;
      try { await invoke(script, '更新', { values, kinds, expected }); }
      catch (error) {
        // A slow broadcast can outlast the child deadline after a successful write.
        const actual = await readAll().catch(() => null);
        if (!actual || !Object.entries(values).every(([key, value]) => (actual.values[key] ?? null) === value
          && (value === null || actual.kinds[key] === (kinds[key] || 'String')))) throw error;
      }
    },
  };
}

function createAntigravityCli({ gateway, clientHome = os.homedir(), env = process.env, run = exec, resolve = resolveAgy,
  getConfig = () => ({}), stateFilePath, allowSystemUserEnv = false,
  userEnv = createWindowsUserEnv({ allowSystemUserEnv, env, run }) } = {}) {
  let launched = null;
  const configDir = agyConfigDir(clientHome);
  let envSync = Promise.resolve();
  const configuredUrl = (cfg) => Number.isInteger(cfg.gateway?.port) ? `http://${LOOPBACK}:${cfg.gateway.port}/antigravity` : null;

  function readSnapshot() {
    if (!fs.existsSync(stateFilePath)) return null;
    try {
      const snapshot = JSON.parse(fs.readFileSync(stateFilePath, 'utf8'));
      if (snapshot.version !== 1 || !USER_ENV_KEYS.every((key) => (snapshot.values[key] === null || typeof snapshot.values[key] === 'string')
        && [undefined, 'String', 'ExpandString'].includes(snapshot.kinds?.[key]))) {
        throw new Error('Invalid snapshot');
      }
      return snapshot;
    } catch { throw new Error('无法读取 Antigravity 用户环境备份；为保护原值，未修改环境变量'); }
  }

  async function applyUserEnv() {
    const cfg = getConfig();
    const enabled = cfg.antigravity?.enabled === true;
    const url = configuredUrl(cfg);
    const token = cfg.gateway?.token;
    if (enabled && (typeof token !== 'string' || !token.trim() || /[\x00-\x20\x7f]/.test(token))) {
      throw new Error('本地网关没有有效的访问令牌');
    }
    if (enabled && !url) throw new Error('本地网关端口无效');
    if (!userEnv) return;
    if (!stateFilePath) throw new Error('缺少 Antigravity 用户环境备份路径');
    const snapshot = readSnapshot();
    if (!snapshot && !enabled) return;
    const { values, kinds = {} } = await userEnv.readAll();
    const current = Object.fromEntries(USER_ENV_KEYS.map((key) => [key, values[key] ?? null]));
    const next = enabled ? { ...gatewayVariables(url, token), [AUTO_COMPACT]: cfg.antigravity.autoCompactThreshold || null,
      NO_PROXY: withLoopback(current.NO_PROXY) } : { ...snapshot.values,
      NO_PROXY: restoreNoProxy(current.NO_PROXY, snapshot.values.NO_PROXY) };
    const targetKinds = enabled ? { NO_PROXY: kinds.NO_PROXY } : { ...snapshot.kinds,
      ...(next.NO_PROXY !== snapshot.values.NO_PROXY ? { NO_PROXY: kinds.NO_PROXY } : {}) };
    if (!snapshot) atomicWrite(stateFilePath, JSON.stringify({ version: 1, values: current, kinds }));
    const patch = Object.fromEntries(USER_ENV_KEYS.filter((key) => next[key] !== current[key]
      || (next[key] !== null && (targetKinds[key] || 'String') !== (kinds[key] || 'String'))).map((key) => [key, next[key]]));
    try {
      if (Object.keys(patch).length) await userEnv.applyPatch(patch, targetKinds, current);
    } catch (error) {
      // Reuse the backup on retry only if the failed first write might have changed the registry.
      if (!snapshot) {
        const actual = await Promise.resolve().then(() => userEnv.readAll()).catch(() => null);
        if (actual && USER_ENV_KEYS.every((key) => (actual.values[key] ?? null) === current[key]
          && actual.kinds?.[key] === kinds[key])) fs.rmSync(stateFilePath, { force: true });
      }
      throw error;
    }
    if (!enabled) fs.rmSync(stateFilePath, { force: true });
  }

  function syncUserEnv() {
    const pending = envSync.then(applyUserEnv);
    envSync = pending.catch(() => {}); // A failed write must not block later retries.
    return pending;
  }

  async function status() {
    const executable = resolve(env);
    const url = configuredUrl(getConfig());
    const injection = userEnv && url ? envSync.then(() => userEnv.readAll())
      .then(({ values }) => values[GATEWAY_URL] === url).catch(() => false) : false;
    if (!executable) return { installed: false, configDir, envInjected: await injection, error: '未找到 agy.exe；请安装 Antigravity CLI 或将其加入 PATH。' };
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
    return { installed: true, configDir, executable, version, running, pid: running ? launched.pid : null,
      gatewayMode: running && launched.gatewayMode, envInjected: await injection };
  }
  async function launch({ cwd, gatewayMode, autoCompactThreshold }) {
    const executable = resolve(env);
    if (!executable) throw new Error('未找到 agy.exe；请先安装 Antigravity CLI');
    const child = gatewayMode ? gatewayEnvironment(gateway, env) : cleanEnvironment(env);
    if (gatewayMode) {
      for (const key of Object.keys(child)) if (key.toUpperCase() === AUTO_COMPACT) delete child[key];
      if (autoCompactThreshold) child[AUTO_COMPACT] = autoCompactThreshold;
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
  return { status, launch, syncUserEnv };
}

module.exports = { createAntigravityCli, agyConfigDir, gatewayEnvironment, cleanEnvironment, envValue, resolveExe, powershell };
