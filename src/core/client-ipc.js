'use strict';

const path = require('node:path');
const { normalizeAgyAutoCompactThreshold } = require('./store.js');
const { validAgyContextWindow } = require('./antigravity-models.js');

function registerClientIpc({ handle, ctx, dialog, publish }) {
  const { store, clientConfig, antigravity, orca } = ctx;
  let workspace = null;
  let restoring = false;
  const orcaPath = () => store.get().orca.executablePath;
  const requestedWorkspace = (scope) => {
    if (scope === 'global') return null;
    if (scope === 'workspace' && workspace) return workspace;
    throw new Error('请先选择工作区目录');
  };
  async function pick(properties, title, filters) {
    const result = await dialog.showOpenDialog({ properties, title, ...(filters ? { filters } : {}) });
    return result.canceled ? null : result.filePaths[0] || null;
  }
  handle('gptplus:client:codex-preview', () => clientConfig.codexPreview());
  handle('gptplus:client:codex-restore', ({ id, revision } = {}) => {
    if (restoring) throw new Error('正在恢复 Codex 配置');
    restoring = true;
    try {
      const restored = ctx.codex.restoreSnapshot(id, revision);
      store.update((draft) => {
        draft.inject.enabled = restored.enabled;
        draft.inject.catalogPath = restored.enabled ? ctx.paths.CATALOG_PATH : null;
        draft.inject.defaultModel = typeof restored.defaultModel === 'string' ? restored.defaultModel : null;
      });
      ctx.markWrite(true);
      publish();
      return clientConfig.codexPreview();
    } finally { restoring = false; }
  });
  handle('gptplus:client:agy-status', () => antigravity.status());
  handle('gptplus:client:agy-auto-compact', (value) => {
    const threshold = normalizeAgyAutoCompactThreshold(value);
    if (typeof value !== 'string' || (value.trim() && !threshold)) {
      throw new Error('自动压缩阈值请填写正整数 Token、K/M 简写或 1%–100% 的整数百分比，留空使用默认值');
    }
    store.update((draft) => { draft.antigravity.autoCompactThreshold = threshold; });
    return publish();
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
  handle('gptplus:client:workspace-pick', async () => {
    const selected = await pick(['openDirectory'], '选择 Antigravity 工作区');
    if (selected) workspace = selected;
    return selected;
  });
  handle('gptplus:client:agy-doc', ({ name, scope } = {}) => {
    const dir = requestedWorkspace(scope);
    return { ...clientConfig.describe(clientConfig.document(name, dir)), skills: name === 'settings.json' ? [] : clientConfig.skills(dir) };
  });
  handle('gptplus:client:agy-save', ({ name, scope, text, revision } = {}) => {
    const file = clientConfig.document(name, requestedWorkspace(scope));
    file.save(text, revision);
    return clientConfig.describe(file);
  });
  handle('gptplus:client:agy-restore', ({ name, scope, id, revision } = {}) => {
    const file = clientConfig.document(name, requestedWorkspace(scope));
    file.restore(id, revision);
    return clientConfig.describe(file);
  });
  handle('gptplus:client:agy-mcp-sync', ({ scope, revision } = {}) => clientConfig.syncMcp(requestedWorkspace(scope), revision));
  handle('gptplus:client:channel-set', ({ target, enabled } = {}) => {
    if (!['antigravity', 'orca'].includes(target) || typeof enabled !== 'boolean') throw new Error('客户端通道无效');
    store.update((draft) => { draft[target].enabled = enabled; });
    return publish();
  });
  handle('gptplus:client:orca-status', () => orca.status(orcaPath()));
  handle('gptplus:client:orca-inspect', () => orca.inspect(orcaPath()));
  handle('gptplus:client:orca-executable', async ({ reset = false } = {}) => {
    const selected = reset ? '' : await pick(['openFile'], '选择 Orca resources/bin/orca.exe', [{ name: 'Orca CLI', extensions: ['exe'] }]);
    if (selected === null) return null;
    if (selected && !/[/\\]resources[/\\]bin[/\\]orca\.exe$/i.test(selected)) throw new Error('请选择 Orca 安装目录下的 resources/bin/orca.exe，而不是桌面程序');
    if (selected && !path.isAbsolute(selected)) throw new Error('请选择绝对路径');
    store.update((draft) => { draft.orca.executablePath = selected; });
    return publish();
  });
  handle('gptplus:client:orca-agent', (agent) => {
    if (!['codex', 'antigravity'].includes(agent)) throw new Error('不支持的默认 Agent');
    store.update((draft) => { draft.orca.defaultAgent = agent; });
    return publish();
  });
  handle('gptplus:client:orca-open', () => orca.open(orcaPath()));
  handle('gptplus:client:orca-restart', () => {
    if (!store.get().orca.enabled) throw new Error('请先开启 Orca 网关通道');
    return orca.restart(orcaPath());
  });
  handle('gptplus:client:orca-child', (patch = {}) => orca.createChild(orcaPath(), patch));
  handle('gptplus:client:orca-worktree-open', (id) => orca.openWorkspace(orcaPath(), id));
}

module.exports = { registerClientIpc };
