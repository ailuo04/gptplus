'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { agyConfigDir, envValue } = require('./antigravity-cli.js');
const { normalizeAgyAutoCompactThreshold } = require('./store.js');
const { validAgyContextWindow } = require('./antigravity-models.js');

function registerClientIpc({ handle, ctx, dialog, shell, publish }) {
  const { store, clientHome, antigravity, orca } = ctx;
  const orcaPath = () => store.get().orca.executablePath;
  async function pick(properties, title, filters, defaultPath) {
    const result = await dialog.showOpenDialog({ properties, title, ...(filters ? { filters } : {}),
      ...(defaultPath ? { defaultPath } : {}) });
    return result.canceled ? null : result.filePaths[0] || null;
  }
  let agyQueue = Promise.resolve();
  function saveAgy(key, value) {
    const pending = agyQueue.then(async () => {
      const before = store.get().antigravity[key];
      store.update((draft) => { draft.antigravity[key] = value; });
      try {
        if (key === 'enabled' || store.get().antigravity.enabled) await ctx.syncAntigravityEnv?.();
      } catch (error) {
        store.update((draft) => { draft.antigravity[key] = before; });
        throw error;
      }
      return publish();
    });
    agyQueue = pending.catch(() => {});
    return pending;
  }

  handle('gptplus:client:agy-status', () => antigravity.status());
  handle('gptplus:client:agy-auto-compact', (value) => {
    const threshold = normalizeAgyAutoCompactThreshold(value);
    if (typeof value !== 'string' || (value.trim() && !threshold)) {
      throw new Error('自动压缩阈值请填写正整数 Token、K/M 简写或 1%–100% 的整数百分比，留空使用默认值');
    }
    return saveAgy('autoCompactThreshold', threshold);
  });
  handle('gptplus:client:agy-context-window', ({ client = 'antigravity', modelKey, windowTokens } = {}) => {
    if (client !== 'antigravity' && client !== 'orca') throw new Error('不支持设置上下文窗口的客户端');
    if (windowTokens !== null && !validAgyContextWindow(windowTokens)) {
      throw new Error('上下文窗口须为 100,000–10,000,000 Token 的整数；留空使用客户端默认值');
    }
    if (typeof modelKey !== 'string' || !ctx.models().some((model) =>
      model.orderKey === modelKey && model.assignedClients.includes(client))) {
      throw new Error(`模型未分配给 ${client === 'orca' ? 'Orca' : 'Antigravity'}`);
    }
    store.update((draft) => {
      // Keep the existing per-model setting as the source for agy on both routes.
      if (windowTokens === null) delete draft.antigravity.modelContextWindows[modelKey];
      else draft.antigravity.modelContextWindows[modelKey] = windowTokens;
    });
    return publish();
  });
  handle('gptplus:client:agy-launch', async () => {
    const cwd = await pick(['openDirectory'], '选择 Antigravity CLI 工作目录');
    if (!cwd) return null;
    const { enabled, autoCompactThreshold } = store.get().antigravity;
    return antigravity.launch({ cwd, gatewayMode: enabled, autoCompactThreshold });
  });
  handle('gptplus:client:agy-open-folder', async () => {
    const preferred = agyConfigDir(clientHome);
    const fallback = path.dirname(preferred);
    const isDir = (dir) => fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory();
    let dir = preferred;
    if (!isDir(preferred)) {
      if (isDir(fallback)) dir = fallback;
      else fs.mkdirSync(preferred, { recursive: true });
    }
    const err = await shell.openPath(dir);
    return { ok: !err, path: dir, ...(err ? { error: err } : {}) };
  });
  handle('gptplus:client:channel-set', ({ target, enabled } = {}) => {
    if (!['antigravity', 'orca'].includes(target) || typeof enabled !== 'boolean') throw new Error('客户端通道无效');
    if (target === 'antigravity') return saveAgy('enabled', enabled);
    store.update((draft) => { draft[target].enabled = enabled; });
    return publish();
  });
  handle('gptplus:client:orca-status', () => orca.status(orcaPath()));
  const findOrcaExecutable = () => (orcaPath() && orca.findExecutable(orcaPath())) || orca.findExecutable('');
  function orcaPickerPath() {
    const executable = orcaPath() || findOrcaExecutable();
    if (executable) return executable;
    const local = envValue(process.env, 'LOCALAPPDATA');
    if (!local) return undefined;
    return [path.join(local, 'Programs', 'orca', 'resources', 'bin'), local].find((dir) =>
      fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory());
  }
  handle('gptplus:client:orca-executable', async ({ reset = false } = {}) => {
    const selected = reset ? '' : await pick(['openFile', 'showHiddenFiles'], '选择 Orca resources/bin/orca.exe',
      [{ name: 'Orca CLI', extensions: ['exe'] }], orcaPickerPath());
    if (selected === null) return null;
    if (selected && !/[/\\]resources[/\\]bin[/\\]orca\.exe$/i.test(selected)) throw new Error('请选择 Orca 安装目录下的 resources/bin/orca.exe，而不是桌面程序');
    if (selected && !path.isAbsolute(selected)) throw new Error('请选择绝对路径');
    store.update((draft) => { draft.orca.executablePath = selected; });
    return publish();
  });
  handle('gptplus:client:orca-open-folder', async () => {
    const executable = findOrcaExecutable();
    if (!executable) return { ok: false, error: '未找到 Orca CLI；请先选择 orca.exe' };
    const dir = path.dirname(executable);
    if (typeof shell.showItemInFolder === 'function') {
      shell.showItemInFolder(executable);
      return { ok: true, path: dir };
    }
    const error = await shell.openPath(dir);
    return error ? { ok: false, path: dir, error } : { ok: true, path: dir };
  });
  handle('gptplus:client:orca-open', () => orca.open(orcaPath()));
  handle('gptplus:client:orca-open-gateway', ({ allowRestart } = {}) => {
    if (!store.get().orca.enabled) throw new Error('请先开启 Orca 网关通道');
    return orca.openGateway(orcaPath(), { allowRestart: allowRestart === true });
  });
  handle('gptplus:client:orca-restart', () => {
    if (!store.get().orca.enabled) throw new Error('请先开启 Orca 网关通道');
    return orca.restart(orcaPath());
  });
}

module.exports = { registerClientIpc };
