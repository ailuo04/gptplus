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
  const rows = (data, field) => Array.isArray(data?.[field]) ? data[field] : [];

  async function command(executable, args, child = local, timeout = 6000) {
    if (!executable) throw new Error('未找到 Orca CLI，请安装 Orca 或选择 resources/bin/orca.exe');
    try {
      const { stdout } = await run(executable, [...args, '--json'], { env: child, windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 });
      const reply = JSON.parse(stdout);
      if (reply?.ok !== true || !reply.result) throw new Error('Orca RPC failed');
      return reply.result;
    } catch { throw new Error(`Orca ${args.slice(0, 2).join(' ')} 未返回可用结果；请检查本机 Orca 状态或版本`); }
  }

  async function status(manual) {
    const executable = resolve(manual, env);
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

  async function inspect(manual) {
    const runtime = await status(manual);
    if (!runtime.running || !runtime.ready) return { runtime };
    const commands = { repos: ['repo', 'list'], worktrees: ['worktree', 'ps'], ports: ['ports'], automations: ['automations', 'list'], agents: ['agent', 'installed'], terminals: ['terminal', 'list', '--limit', '100'] };
    const failures = [];
    const data = Object.fromEntries(await Promise.all(Object.entries(commands).map(async ([key, args]) => {
      try { return [key, rows(await command(runtime.executable, args), key)]; }
      catch { failures.push(key); return [key, []]; }
    })));
    // Avoid sending conversation excerpts, repo hook bodies, automation prompts or secrets to the renderer.
    return { runtime, failures,
      repos: data.repos.map(({ id, displayName, path, kind }) => ({ id, displayName, path, kind })),
      worktrees: data.worktrees.filter((row) => !row.isArchived).map(({ worktreeId, repoId, repo, path, branch, displayName, status, liveTerminalCount, agents }) => ({
        worktreeId, repoId, repo, path, branch, displayName, status, liveTerminalCount,
        agents: Array.isArray(agents) ? agents.map(({ agentType, state }) => ({ agentType, state })) : [],
      })),
      ports: data.ports.map(({ port, protocol, pid, processName }) => ({ port, protocol, pid, processName })),
      automations: data.automations.map(({ id, name, title, enabled, status, nextRunAt }) => ({ id, name: name || title, enabled, status, nextRunAt })),
      terminals: data.terminals.map(({ handle, paneTitle, title, worktreeId, agentIdentity, state }) => ({ handle, title: paneTitle || title, worktreeId, agentIdentity, state })),
      agents: data.agents.map(({ id, name, default: isDefault }) => ({ id, name, isDefault })),
    };
  }

  async function open(manual) {
    const runtime = await status(manual);
    if (!runtime.installed) throw new Error(runtime.error);
    await command(runtime.executable, ['open'], local, 30000);
    const current = await status(manual);
    if (!Number.isSafeInteger(current.pid) || current.pid <= 0) throw new Error('Orca 已请求启动，但尚无法确认窗口');
    // This path is only called by the explicit reveal button.
    const { stdout } = await run(powershell(env), ['-NoProfile', '-NonInteractive', '-Command',
      `(New-Object -ComObject WScript.Shell).AppActivate(${current.pid})`], { windowsHide: true, env: local, timeout: 6000 });
    return { ok: true, activated: stdout.trim().toLowerCase() === 'true' };
  }

  async function restart(manual) {
    if (restarting) throw new Error('Orca 正在切换网关模式');
    restarting = true;
    try {
      const runtime = await status(manual);
      if (!runtime.installed || runtime.running === null) throw new Error(runtime.error);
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
      if (!next.running || !next.pid || next.pid === runtime.pid) throw new Error('未确认新的 Orca 进程已经启动');
      launched = { pid: next.pid, executable: runtime.executable };
      return { ...next, launchedWithGateway: true };
    } finally { restarting = false; }
  }

  async function createChild(manual, { name, parentId, agent }) {
    if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,79}$/u.test(name) || !['codex', 'antigravity'].includes(agent)) throw new Error('请输入有效的工作树名称和 Agent');
    const executable = resolve(manual, env);
    const [worktrees, agents] = await Promise.all([command(executable, ['worktree', 'ps']), command(executable, ['agent', 'installed'])]);
    const parent = rows(worktrees, 'worktrees').find((row) => row.worktreeId === parentId && !row.isArchived);
    if (!parent?.repoId) throw new Error('父工作树已不可用，请刷新列表');
    if (!rows(agents, 'agents').some(({ id }) => id === agent)) throw new Error('所选 Agent 在此 Orca 实例不可用');
    const result = await command(executable, ['worktree', 'create', '--repo', `id:${parent.repoId}`, '--parent-worktree', `id:${parentId}`,
      '--name', name, '--agent', agent, '--setup', 'skip'], local, 60000);
    return { created: true, launchKind: result.launch?.outcome?.kind || (result.agentTerminalHandle ? 'terminal' : null) };
  }

  async function openWorkspace(manual, id) {
    if (typeof id !== 'string' || !id || id.length > 4096) throw new Error('工作树标识无效');
    const executable = resolve(manual, env);
    await command(executable, ['worktree', 'activate', '--worktree', `id:${id}`]);
    return open(manual);
  }

  return { status, inspect, open, restart, createChild, openWorkspace };
}

module.exports = { createOrcaController };
