import { renderProviders } from './providers.js';
import { renderModels } from './models.js';
import { clientButton, clientPanel, clientOverview, clientConfirm, backupPicker, clientPathBar, modelHasClient } from './client-ui.js';

const viewState = { limitsDraft: null, limitsError: '', limitsBusy: false, pendingRestore: false, restoreBusy: false, injectWarning: null };

function modelSettings(ctx, { modelLimits, inject }) {
  const { el, icon } = ctx;
  const needsRelaunch = !!ctx.state.relaunchNeeded;
  if (!viewState.limitsDraft) viewState.limitsDraft = {
    contextWindow: String(modelLimits.contextWindow ?? ''),
    autoCompactTokenLimit: modelLimits.autoCompactTokenLimit == null ? '' : String(modelLimits.autoCompactTokenLimit),
  };
  const draft = viewState.limitsDraft;

  const contextInput = el('input', {
    class: 'input mono',
    type: 'number',
    value: draft.contextWindow,
    attrs: { min: '1024', max: '100000000', step: '1', 'aria-label': '上下文窗口 Token', style: 'width:150px' },
    on: { input: (e) => { draft.contextWindow = e.target.value; viewState.limitsError = ''; } },
  });

  const compactInput = el('input', {
    class: 'input mono',
    type: 'number',
    value: draft.autoCompactTokenLimit,
    attrs: { min: '1024', max: String(draft.contextWindow || 1_000_000), step: '1', placeholder: '留空 = 客户端默认', 'aria-label': '自动压缩阈值 Token', style: 'width:150px' },
    on: { input: (e) => { draft.autoCompactTokenLimit = e.target.value; viewState.limitsError = ''; } },
  });

  const contextValue = Number(draft.contextWindow);
  const compactValue = draft.autoCompactTokenLimit === '' ? null : Number(draft.autoCompactTokenLimit);
  const ratio = Number.isSafeInteger(contextValue) && contextValue > 0 && Number.isSafeInteger(compactValue)
    ? `约 ${Math.round((compactValue / contextValue) * 100)}%`
    : '未启用自动压缩';

  return clientPanel(ctx, '本机设置', [
    el('div', { class: 'client-settings-rows' }, [
      el('div', { class: 'setting' }, [
        el('div', { class: 'setting-main' }, [
          el('div', { class: 'setting-title', text: '上下文窗口 Token' }),
          el('div', { class: 'setting-desc', text: '仅声明客户端上下文，不改变模型实际能力。建议不超过最小模型的真实上限。' }),
        ]),
        el('div', { class: 'setting-ctl' }, [contextInput]),
      ]),
      el('div', { class: 'setting' }, [
        el('div', { class: 'setting-main' }, [
          el('div', { class: 'setting-title', text: '自动压缩阈值 Token' }),
          el('div', { class: 'setting-desc', text: `必须小于上下文窗口；留空使用客户端默认值。当前：${ratio}` }),
        ]),
        el('div', { class: 'setting-ctl' }, [compactInput]),
      ]),
    ]),
    viewState.limitsError ? el('div', { class: 'hint-error', text: viewState.limitsError }) : null,
    el('div', { class: 'client-toolbar' }, [
      el('button', {
        class: 'btn btn-sm btn-primary' + (viewState.limitsBusy ? ' is-busy' : ''),
        type: 'button',
        disabled: viewState.limitsBusy ? true : null,
        on: { click: () => void saveModelLimits(ctx) },
      }, [icon('check', 13), el('span', { text: viewState.limitsBusy ? '保存中…' : '保存上下文设置' })]),
      !needsRelaunch ? el('span', {
        class: 'hint',
        text: inject.enabled ? '重启 ChatGPT 后生效。' : '开启注入并重启 ChatGPT 后生效。',
      }) : null,
    ]),
  ], { description: '模型上下文' });
}

function configPaths(ctx, { inject, codex }) {
  const { el, icon } = ctx;
  const configPath = codex.configPath || '';
  const catalogPath = codex.catalogPath || inject.catalogPath || '';
  const on = !!inject.enabled;

  const foot = el('div', { class: 'client-toolbar' }, [
    el('button', {
      class: 'btn btn-sm btn-accent',
      type: 'button',
      on: { click: () => void openCodex(ctx) },
    }, [icon('folder', 13), el('span', { text: '打开 Codex 目录' })]),
    el('span', { class: 'right' }),
    viewState.pendingRestore
      ? el('div', { class: 'client-toolbar' }, [
          el('span', { class: 'hint', text: '会删除 Codex 配置里我们写入的模型清单，官方模型立刻恢复。' }),
          el('button', {
            class: 'btn btn-sm btn-ghost',
            type: 'button',
            on: {
              click: () => {
                viewState.pendingRestore = false;
                ctx.renderCurrent(true);
              },
            },
          }, [el('span', { text: '取消' })]),
          el('button', {
            class: 'btn btn-sm btn-danger',
            type: 'button',
            on: { click: () => void restoreInject(ctx) },
          }, [icon('trash', 13), el('span', { text: '确认还原' })]),
        ])
      : el('button', {
          class: 'btn btn-sm ' + (on ? 'btn-danger' : 'btn-ghost'),
          type: 'button',
          disabled: viewState.restoreBusy || !on ? true : null,
          title: on ? '移除注入，让 ChatGPT 回到官方模型' : '当前没有注入',
          on: {
            click: () => {
              viewState.pendingRestore = true;
              ctx.renderCurrent(true);
            },
          },
        }, [icon('trash', 13), el('span', { text: '还原注入' })]),
  ]);

  return [clientPathBar(ctx, 'Codex 配置', configPath), clientPathBar(ctx, '模型目录', catalogPath), foot];
}

async function saveModelLimits(ctx) {
  if (viewState.limitsBusy) return;
  const draft = viewState.limitsDraft || {};
  const contextWindow = Number(String(draft.contextWindow ?? '').trim());
  const compactText = String(draft.autoCompactTokenLimit ?? '').trim();
  const compactLimit = compactText ? Number(compactText) : null;

  if (!Number.isSafeInteger(contextWindow) || contextWindow < 1024 || contextWindow > 100_000_000) {
    viewState.limitsError = '上下文窗口必须是 1024-100000000 之间的整数';
    ctx.renderCurrent(true);
    ctx.toast('上下文窗口不合法，未保存', 'warn');
    return;
  }
  if (compactLimit !== null && (!Number.isSafeInteger(compactLimit) || compactLimit < 1024 || compactLimit > contextWindow)) {
    viewState.limitsError = '自动压缩阈值必须是 1024 到上下文窗口（含）之间的整数，或留空使用客户端默认值';
    ctx.renderCurrent(true);
    ctx.toast('自动压缩阈值不合法，未保存', 'warn');
    return;
  }

  viewState.limitsError = '';
  viewState.limitsBusy = true;
  try {
    const status = await ctx.api.setModelLimits({
      contextWindow,
      autoCompactTokenLimit: compactLimit,
    });
    ctx.state.status = status;
    ctx.state.modelLimits = status && status.modelLimits
      ? status.modelLimits
      : { contextWindow, autoCompactTokenLimit: compactLimit };
    viewState.limitsDraft = null;
    const msg = '模型上下文设置已保存；重启 ChatGPT 客户端后生效';
    markRelaunchIfInjected(ctx);
    ctx.toast(msg, 'ok');
    ctx.logLocal('info', msg);
  } catch (err) {
    viewState.limitsError = ctx.describeError(err, '保存模型上下文设置失败');
    ctx.toastError(err, '保存模型上下文设置失败');
  } finally {
    viewState.limitsBusy = false;
    await ctx.reload('codex');
  }
}

async function openCodex(ctx) {
  try {
    const res = await ctx.api.openCodexFolder();
    if (res && res.ok) {
      ctx.toast('已在资源管理器中打开 Codex 配置目录', 'ok');
    } else {
      ctx.toast(`打开目录失败：${(res && res.error) || '未知错误'}`, 'error');
    }
  } catch (err) {
    ctx.toastError(err, '打开 Codex 目录失败');
  }
}

async function restoreInject(ctx) {
  if (viewState.restoreBusy) return;
  viewState.restoreBusy = true;
  try {
    const status = await ctx.api.setInject({ enabled: false });
    ctx.state.status = status;
    viewState.pendingRestore = false;
    const msg = '已还原注入：Codex 配置里的自定义模型清单已移除，重启客户端后回到官方模型';
    ctx.toast(msg, 'warn');
    ctx.logLocal('warn', msg);
  } catch (err) {
    ctx.toastError(err, '还原注入失败');
  } finally {
    viewState.restoreBusy = false;
    await ctx.reload('codex');
  }
}
function markRelaunchIfInjected(ctx) {
  if ((ctx.state.inject || ctx.state.status?.inject)?.enabled) ctx.markRelaunchNeeded?.();
}

export function renderCodex(root, ctx, actions) {
  const { el, icon, state } = ctx;
  const inject = state.inject || state.status?.inject || {};
  const codex = state.status?.codex || {};
  const modelLimits = state.modelLimits || state.status?.modelLimits || { contextWindow: 1_000_000, autoCompactTokenLimit: null };
  const doc = state.codexPreview;
  const models = (state.models || []).filter((model) => model.enabled && modelHasClient(model, 'codex'));
  const update = async (patch) => {
    const next = await ctx.api.setInject(patch);
    state.status = next;
    state.inject = next?.inject || state.inject;
    if (Array.isArray(next?.models)) state.models = next.models;
    if (patch.enabled !== undefined || inject.enabled) ctx.markRelaunchNeeded?.();
    await ctx.reload('codex');
  };
  const toggleInjection = async () => {
    const gateway = state.gateway || state.status?.gateway || {};
    viewState.injectWarning = null;
    if (!inject.enabled) {
      if (!models.length) {
        viewState.injectWarning = { text: '没有分配给 Codex 的已启用模型，请在下方为 Codex 启用模型。' };
      } else if (!gateway.enabled || !gateway.running) {
        viewState.injectWarning = {
          text: gateway.enabled ? '本地网关已启用但没有在运行，请先启动网关。' : '本地网关未运行，请先在设置中启用网关。',
          settings: true,
        };
      }
      if (viewState.injectWarning) {
        ctx.toast(viewState.injectWarning.settings ? '请先启动本地网关：网关未运行' : '没有已启用的模型', 'warn');
        ctx.renderCurrent(true, { preserveScrollTop: true });
        return;
      }
    }
    await update({ enabled: !inject.enabled });
  };
  const warning = viewState.injectWarning;
  const notice = inject.enabled && state.relaunchNeeded
    ? el('div', { class: 'note note-warn relaunch-note', attrs: { role: 'alert' } }, [
        icon('alert', 15), el('span', { text: '配置已修改，需要重启 ChatGPT 客户端后生效。请点击左侧红色“重启 ChatGPT”。' }),
      ])
    : !inject.enabled && warning
      ? el('div', { class: 'note note-warn', attrs: { role: 'alert' } }, [
          icon('alert', 15), el('span', { text: warning.text }),
          warning.settings ? clientButton(ctx, '去设置', () => ctx.navigate('settings')) : null,
        ])
      : null;
  actions.replaceChildren(
    clientButton(ctx, '刷新', () => ctx.reload('codex'), { icon: 'refresh' }),
    clientButton(ctx, '重启 ChatGPT', () => clientConfirm(ctx, '重启 ChatGPT', '请先保存正在进行的工作。ChatGPT 将退出并重新读取配置。', () => ctx.relaunchChatGpt(), [], '确认重启'), { icon: 'refresh' }),
  );
  root.replaceChildren(
    clientOverview(ctx, {
      target: 'codex', enabled: inject.enabled, toggle: toggleInjection,
      description: '模型注入 · /v1',
      metrics: [
        { label: '注入状态', chip: { text: inject.enabled ? '已注入' : '未注入', tone: inject.enabled ? 'chip-codex' : '' }, value: `${models.length} 个启用模型` },
        { label: '当前默认模型', value: inject.defaultModel || '清单首个模型', mono: !!inject.defaultModel },
        { label: '配置文件状态', value: codex.configExists === false ? '首次注入时创建' : '已就绪' },
      ],
      notice,
    }),
    modelSettings(ctx, { modelLimits, inject }),
    renderProviders(ctx, 'codex'),
    renderModels(ctx, 'codex', inject.defaultModel || '', (slug) => update({ defaultModel: slug })),
    clientPanel(ctx, '配置文件与快照', [
      ...configPaths(ctx, { inject, codex }),
      ...(doc ? [
        el('details', { class: 'client-preview' }, [el('summary', { text: '查看本机配置全文（可能含敏感信息）' }),
          el('pre', { class: 'client-code', text: doc.text || '—' })]),
        backupPicker(ctx, doc, async (id) => {
          state.codexPreview = await ctx.api.restoreCodexSnapshot({ id, revision: doc.revision });
          ctx.markRelaunchNeeded?.();
          await ctx.reload('codex');
          ctx.toast('Codex 快照已恢复', 'ok');
        }),
      ] : [el('p', { class: 'hint', text: '尚未读取配置' })]),
    ], {
      description: 'config.toml · 校验 TOML，保留最近 10 份快照',
      trailing: doc ? el('span', { class: `chip ${doc.valid ? 'chip-ok' : 'chip-err'}`, text: !doc.exists ? '文件尚未生成' : doc.valid ? 'TOML 语法有效' : doc.error }) : null,
    }),
    clientPanel(ctx, 'MCP 服务器', doc?.mcp?.length ? [el('div', { class: 'client-list' }, doc.mcp.map((row) =>
      el('div', { class: 'client-data-row' }, [el('strong', { text: row.name }), el('span', { class: 'mono muted', text: row.transport }),
        el('span', { class: `chip ${row.enabled ? 'chip-ok' : ''}`, text: row.enabled ? '已启用' : '已停用' })])))] : [el('div', { class: 'client-empty', text: doc?.valid ? '未配置 MCP 服务器' : '没有可读取的 MCP 列表' })],
    { description: `共 ${doc?.mcp?.length || 0} 项` }),
  );
}
