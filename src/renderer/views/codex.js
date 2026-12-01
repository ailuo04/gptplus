import { renderModels } from './models.js';
import {
  clientButton,
  clientPanel,
  clientOverview,
  clientConfirm,
  clientPathBar,
  modelHasClient,
  formatContextBadge,
  contextPresetChips,
} from './client-ui.js';

const CODEX_PRESETS = [
  { label: '200K', value: 200_000 },
  { label: '400K', value: 400_000 },
  { label: '1M', value: 1_000_000 },
  { label: '2M', value: 2_000_000 },
];

const viewState = { limitsDraft: null, limitsError: '', limitsBusy: false, restoreBusy: false, injectWarning: null };

function contextSettingsPanel(ctx, modelLimits) {
  const { el } = ctx;
  const needsRelaunch = !!ctx.state.relaunchNeeded;
  const sourceKey = `${modelLimits.contextWindow ?? ''}|${modelLimits.autoCompactTokenLimit ?? ''}`;
  if (!viewState.limitsDraft || (!viewState.limitsDraft.dirty && viewState.limitsDraft.sourceKey !== sourceKey)) {
    viewState.limitsDraft = {
      sourceKey,
      dirty: false,
      contextWindow: String(modelLimits.contextWindow ?? ''),
      autoCompactTokenLimit: modelLimits.autoCompactTokenLimit == null ? '' : String(modelLimits.autoCompactTokenLimit),
    };
  }
  const draft = viewState.limitsDraft;

  const contextInput = el('input', {
    class: 'input mono',
    type: 'number',
    value: draft.contextWindow,
    attrs: { min: '1024', max: '100000000', step: '1', 'aria-label': '上下文窗口 Token', style: 'width:138px' },
    on: {
      input: (e) => {
        draft.contextWindow = e.target.value;
        draft.dirty = true;
        viewState.limitsError = '';
      },
    },
  });

  const compactInput = el('input', {
    class: 'input mono',
    type: 'number',
    value: draft.autoCompactTokenLimit,
    attrs: {
      min: '1024',
      max: String(draft.contextWindow || 1_000_000),
      step: '1',
      placeholder: '留空 = 客户端默认',
      'aria-label': '自动压缩阈值 Token',
      style: 'width:146px',
    },
    on: {
      input: (e) => {
        draft.autoCompactTokenLimit = e.target.value;
        draft.dirty = true;
        viewState.limitsError = '';
      },
    },
  });

  const ratioText = () => {
    const win = Number(contextInput.value);
    const limit = Number(compactInput.value);
    return win > 0 && limit > 0 ? `约 ${Math.round((limit / win) * 100)}%` : '压缩：客户端默认';
  };
  const ratio = el('span', { class: 'hint mono client-context-ratio', text: ratioText() });

  let presetsSlot = null;
  const syncPresets = () => {
    if (!presetsSlot) return;
    const next = contextPresetChips(ctx, CODEX_PRESETS, contextInput.value, (picked) => {
      draft.contextWindow = picked;
      draft.dirty = true;
      contextInput.value = picked;
      compactInput.setAttribute('max', String(picked || 1_000_000));
      viewState.limitsError = '';
      ratio.textContent = ratioText();
      syncPresets();
    }, viewState.limitsBusy);
    presetsSlot.replaceWith(next);
    presetsSlot = next;
  };
  presetsSlot = el('span');
  syncPresets();

  for (const input of [contextInput, compactInput]) {
    input.addEventListener('input', () => {
      compactInput.setAttribute('max', String(contextInput.value || 1_000_000));
      ratio.textContent = ratioText();
      syncPresets();
    });
  }

  const badge = el('span', {
    class: 'chip chip-codex mono client-context-badge',
    text: formatContextBadge(modelLimits.contextWindow),
  });

  return clientPanel(ctx, '整体上下文与自动压缩', [
    el('div', { class: 'setting client-context-setting' }, [
      el('div', { class: 'setting-main' }, [
        el('div', { class: 'setting-title-row' }, [
          el('span', { class: 'setting-title', text: '全局统一模型容量' }),
          presetsSlot,
        ]),
        el('div', {
          class: 'setting-desc',
          text: needsRelaunch
            ? '设置已写入，重启 ChatGPT 后生效；Codex 下所有模型共用同一容量。'
            : 'Codex 通道下所有模型共用此上下文总量，切换模型不会发生容量突变；压缩阈值留空采用客户端默认。',
        }),
        viewState.limitsError ? el('div', { class: 'hint-error', text: viewState.limitsError }) : null,
      ]),
      el('div', { class: 'setting-ctl limits-controls' }, [
        el('label', { class: 'client-field' }, [el('span', { text: '上下文窗口 Token' }), contextInput]),
        el('label', { class: 'client-field' }, [el('span', { text: '自动压缩阈值 Token' }), compactInput]),
        ratio,
        clientButton(ctx, '保存设置', () => saveModelLimits(ctx), { icon: 'check', tone: 'btn-accent', disabled: viewState.limitsBusy }),
      ]),
    ]),
  ], { tone: 'codex', trailing: badge, className: 'client-context-panel' });
}

function directoryPanel(ctx, codex) {
  return clientPanel(ctx, '本机目录', [
    clientPathBar(ctx, '配置文件目录', codex.configPath, [
      clientButton(ctx, '打开 Codex 目录', () => openCodex(ctx), { icon: 'folder' }),
    ]),
  ]);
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
    ctx.markRelaunchNeeded?.();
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
  actions.replaceChildren(clientButton(ctx, '刷新', () => ctx.reload('codex'), { icon: 'refresh' }));
  root.replaceChildren(
    clientOverview(ctx, {
      target: 'codex', enabled: inject.enabled, toggle: toggleInjection,
      description: '/v1',
      actions: [
        clientButton(ctx, '重启 ChatGPT', () => clientConfirm(ctx, '重启 ChatGPT', '请先保存正在进行的工作。ChatGPT 将退出并重新读取配置。',
          () => ctx.relaunchChatGpt(), [], '确认重启'), { icon: 'refresh' }),
        clientButton(ctx, '还原注入', () => clientConfirm(ctx, '还原注入', '移除 gpt++ 模型清单，重启 ChatGPT 后恢复官方模型。',
          () => restoreInject(ctx), [], '确认还原'), { icon: 'trash', disabled: !inject.enabled || viewState.restoreBusy }),
      ],
      metrics: [
        { label: '注入状态', chip: { text: inject.enabled ? '已注入' : '未注入', tone: inject.enabled ? 'chip-codex' : '' }, value: `${models.length} 个启用模型` },
        { label: '配置文件状态', value: codex.configExists === false ? '首次注入时创建' : '已就绪' },
      ],
      notice,
    }),
    contextSettingsPanel(ctx, modelLimits),
    renderModels(ctx, 'codex', inject.defaultModel || ''),
    directoryPanel(ctx, codex),
  );
}
