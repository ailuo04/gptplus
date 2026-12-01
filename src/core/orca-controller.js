'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const fs = require('node:fs');
const { gatewayEnvironment, cleanEnvironment, envValue, resolveExe, powershell } = require('./antigravity-cli.js');
const exec = promisify(execFile);

function resolveOrca(manual, env) {
  return resolveExe('orca.exe', manual, env, ['LOCALAPPDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)'].map((key) =>
    path.join(envValue(env, key), ...(key === 'LOCALAPPDATA' ? ['Programs'] : []), 'orca', 'resources', 'bin')));
}

function desktopProcess(executable) {
  const app = path.resolve(path.dirname(executable), '..', '..', 'Orca.exe');
  if (path.basename(path.dirname(executable)).toLowerCase() !== 'bin' || !fs.statSync(app, { throwIfNoEntry: false })?.isFile()) {
    throw new Error('找不到该 CLI 对应的 Orca 桌面程序；请在 Orca 里退出后再用网关模式启动');
  }
  return app;
}

function createOrcaController({ gateway, env = process.env, run = exec, resolve = resolveOrca } = {}) {
  const local = Object.fromEntries(Object.entries(cleanEnvironment(env)).filter(([key]) => !/^ORCA_/i.test(key)));
  let launched = null;
  let restarting = false;

  async function command(executable, args, child = local, timeout = 6000) {
    if (!executable) throw new Error('未找到 Orca CLI，请安装 Orca 或选择 resources/bin/orca.exe');
    try {
      const { stdout } = await run(executable, [...args, '--json'], { env: child, windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 });
      const reply = JSON.parse(stdout);
      if (reply?.ok !== true || !reply.result) throw new Error('Orca RPC failed');
      return reply.result;
    } catch { throw new Error(`Orca ${args.slice(0, 2).join(' ')} 未返回可用结果；请检查本机 Orca 状态或版本`); }
  }

  const findExecutable = (manual) => resolve(manual, env);

  async function status(manual) {
    const executable = findExecutable(manual);
    if (!executable) return { installed: false, error: '未找到 Orca CLI；请选择 Orca 安装目录下的 resources/bin/orca.exe。' };
    try {
      const result = await command(executable, ['status']);
      const app = result.app || {};
      if (typeof app.running !== 'boolean') throw new Error('Invalid Orca status');
      if (!app.running || app.pid !== launched?.pid || executable !== launched?.executable) launched = null;
      const explicit = app.gatewayMounted ?? result.runtime?.gatewayMounted;
      return { installed: true, executable, running: app.running, pid: app.pid || null,
        ready: result.runtime?.reachable === true, version: result.runtime?.appVersion || app.version || null,
        gatewayMounted: typeof explicit === 'boolean' ? explicit : null, launchedWithGateway: !!launched };
    } catch { return { installed: true, executable, running: null, error: '无法静默读取 Orca 状态。' }; }
  }

  async function activate(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Orca 已请求启动，但尚无法确认窗口');
    const { stdout } = await run(powershell(env), ['-NoProfile', '-NonInteractive', '-Command',
      `(New-Object -ComObject WScript.Shell).AppActivate(${pid})`], { windowsHide: true, env: local, timeout: 6000 });
    return stdout.trim().toLowerCase() === 'true';
  }

  async function reveal(manual, executable) {
    await command(executable, ['open'], local, 30000);
    const current = await status(manual);
    return { ...current, activated: await activate(current.pid) };
  }

  async function open(manual) {
    const runtime = await status(manual);
    if (!runtime.installed) throw new Error(runtime.error);
    const { activated } = await reveal(manual, runtime.executable);
    return { ok: true, activated };
  }

  async function launchGateway(manual, runtime) {
    const child = gatewayEnvironment(gateway, local, 'orca');
    if (runtime.running) {
      if (!Number.isSafeInteger(runtime.pid) || runtime.pid <= 0) throw new Error('无法安全定位 Orca 进程');
      const app = desktopProcess(runtime.executable);
      const script = `$p=Get-Process -Id ${runtime.pid} -ErrorAction Stop; if ($p.Path -ne $env:GPTPLUS_ORCA_APP -or -not $p.CloseMainWindow() -or -not $p.WaitForExit(8000)) { exit 1 }`;
      try { await run(powershell(env), ['-NoProfile', '-NonInteractive', '-Command', script],
        { env: { ...local, GPTPLUS_ORCA_APP: app }, windowsHide: true, timeout: 11000 }); }
      catch { throw new Error('Orca 未正常退出，未强制结束。保存会话并从 Orca 菜单完全退出后重试。'); }
    }
    await command(runtime.executable, ['open'], child, 30000);
    const next = await status(manual);
    if (!next.running || !Number.isSafeInteger(next.pid) || next.pid <= 0 || next.pid === runtime.pid) {
      throw new Error('未确认新的 Orca 进程已经启动');
    }
    launched = { pid: next.pid, executable: runtime.executable };
    return { ...next, launchedWithGateway: true };
  }

  async function withGatewayTransition(manual, action) {
    if (restarting) throw new Error('Orca 正在切换网关模式');
    restarting = true;
    try {
      const runtime = await status(manual);
      if (!runtime.installed || runtime.running === null) throw new Error(runtime.error);
      return await action(runtime);
    } finally { restarting = false; }
  }

  function restart(manual) {
    return withGatewayTransition(manual, (runtime) => launchGateway(manual, runtime));
  }

  function openGateway(manual, { allowRestart = true } = {}) {
    return withGatewayTransition(manual, async (runtime) => {
      if (runtime.running && (runtime.gatewayMounted === true || runtime.launchedWithGateway === true)) {
        return { ...await reveal(manual, runtime.executable), restarted: false };
      }
      if (runtime.running && !allowRestart) throw new Error('Orca 当前未挂载网关，请重新检查状态并确认切换后再试');
      const next = await launchGateway(manual, runtime);
      return { ...next, restarted: runtime.running, activated: await activate(next.pid) };
    });
  }

  return { status, open, restart, openGateway, findExecutable };
}

module.exports = { createOrcaController };
