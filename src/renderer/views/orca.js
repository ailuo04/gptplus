import { renderModels } from './models.js';
import {
  clientButton,
  clientPanel,
  clientOverview,
  clientConfirm,
  clientPathBar,
  formatContextBadge,
  contextPresetChips,
} from './client-ui.js';

const ORCA_PRESETS = [
  { label: '默认', value: null },
  { label: '200K', value: 200_000 },
  { label: '400K', value: 400_000 },
  { label: '1M', value: 1_000_000 },
  { label: '2M', value: 2_000_000 },
];

const viewState = { draft: null, error: '', busy: false };

export async function openOrca(ctx) {
  if (!ctx.state.status?.orca?.enabled) {
    const status = await ctx.api.openOrca();
    ctx.toast(status.activated ? '已唤起 Orca' : 'Orca 已运行，系统未确认窗口激活', status.activated ? 'ok' : 'warn');
    await ctx.reload(ctx.state.view);
    return;
  }
  if ((ctx.state.gateway || ctx.state.status?.gateway)?.running === false) throw new Error('本地网关未运行');
  const runtime = await ctx.api.getOrcaStatus();
  const launch = async (allowRestart) => {
    const result = await ctx.api.openOrcaGateway({ allowRestart });
    const message = result.restarted ? '已切换为网关模式并唤起 Orca' : '已以网关模式唤起 Orca';
    ctx.toast(result.activated ? message : 'Orca 已在网关模式运行，系统未确认窗口激活', result.activated ? 'ok' : 'warn');
    await ctx.reload(ctx.state.view);
  };
  if (runtime?.running && !runtime.gatewayMounted && !runtime.launchedWithGateway) {
    clientConfirm(ctx, '以网关模式唤起 Orca',
      '检测到 Orca 正在运行但未挂载网关。继续将关闭当前窗口并以网关模式重新唤起，请先保存会话与终端任务。',
      () => launch(true), [], '确认切换并唤起');
  } else await launch(false);
}

async function saveOrcaLimits(ctx, contextInput) {
  if (viewState.busy) return;
  if (contextInput.validity?.badInput) {
    viewState.error = '上下文窗口请输入整数 Token，或留空使用默认值';
    ctx.renderCurrent(true, { preserveScrollTop: true });
    ctx.toast('上下文窗口不合法，未保存', 'warn');
    return;
  }
  const rawWindow = String(viewState.draft?.contextWindow ?? contextInput.value ?? '').trim();
  const windowTokens = rawWindow ? Number(rawWindow) : null;
  if (windowTokens !== null && (!Number.isSafeInteger(windowTokens) || windowTokens < 100_000 || windowTokens > 10_000_000)) {
    viewState.error = '上下文窗口须为 100,000–10,000,000 Token 的整数，或留空使用客户端默认值';
    ctx.renderCurrent(true, { preserveScrollTop: true });
    ctx.toast('上下文窗口不合法，未保存', 'warn');
    return;
  }

  viewState.error = '';
  viewState.busy = true;
  try {
    const next = await ctx.api.setAgyContextWindow({ client: 'orca', windowTokens });
    ctx.state.status = next;
    viewState.draft = null;
    ctx.toast('Orca 整体上下文设置已保存', 'ok');
    ctx.renderChrome?.();
    ctx.renderCurrent?.(true, { preserveScrollTop: true });
  } catch (err) {
    viewState.error = ctx.describeError(err, '保存 Orca 上下文设置失败');
    ctx.toastError(err, '保存 Orca 上下文设置失败');
    ctx.renderCurrent?.(true, { preserveScrollTop: true });
  } finally {
    viewState.busy = false;
  }
}

function contextSettingsPanel(ctx, config) {
  const { el } = ctx;
  const sourceKey = String(config.contextWindow ?? '');
  if (!viewState.draft || (!viewState.draft.dirty && viewState.draft.sourceKey !== sourceKey)) {
    viewState.draft = {
      sourceKey,
      dirty: false,
      contextWindow: config.contextWindow == null ? '' : String(config.contextWindow),
    };
  }
  const draft = viewState.draft;

  const contextInput = el('input', {
    class: 'input mono',
    type: 'number',
    value: draft.contextWindow,
    attrs: {
      'aria-label': '上下文窗口 Token',
      min: '100000',
      max: '10000000',
      step: '1',
      placeholder: '留空 = 客户端默认',
      style: 'width:154px',
    },
    on: {
      input: (e) => {
        draft.contextWindow = e.target.value;
        draft.dirty = true;
        viewState.error = '';
      },
    },
  });

  let presetsSlot = el('span');
  const syncPresets = () => {
    const next = contextPresetChips(ctx, ORCA_PRESETS, contextInput.value, (picked) => {
      draft.contextWindow = picked;
      draft.dirty = true;
      contextInput.value = picked;
      viewState.error = '';
      syncPresets();
    }, viewState.busy);
    presetsSlot.replaceWith(next);
    presetsSlot = next;
  };
  syncPresets();
  contextInput.addEventListener('input', syncPresets);

  const badge = el('span', {
    class: `chip mono client-context-badge${config.contextWindow ? ' chip-orca' : ''}`,
    text: formatContextBadge(config.contextWindow),
  });

  return clientPanel(ctx, '整体上下文容量', [
    el('div', { class: 'setting client-context-setting' }, [
      el('div', { class: 'setting-main' }, [
        el('div', { class: 'setting-title-row' }, [
          el('span', { class: 'setting-title', text: '全局统一模型容量' }),
          presetsSlot,
        ]),
        el('div', {
          class: 'setting-desc',
          text: 'Orca 网关通道下所有模型共用此整体上下文总量（独立于 Codex 与 Antigravity），切换模型容量不变；留空使用客户端默认值。在挂载网关的 Orca 中新开 agy 会话生效。',
        }),
        viewState.error ? el('div', { class: 'hint-error', text: viewState.error }) : null,
      ]),
      el('div', { class: 'setting-ctl limits-controls' }, [
        el('label', { class: 'client-field' }, [el('span', { text: '上下文窗口 Token' }), contextInput]),
        clientButton(ctx, '保存设置', () => saveOrcaLimits(ctx, contextInput), {
          tone: 'btn-accent',
          icon: 'check',
          disabled: viewState.busy,
        }),
      ]),
    ]),
  ], { tone: 'orca', trailing: badge, className: 'client-context-panel' });
}

export function renderOrca(root, ctx, actions) {
  const { el, state } = ctx;
  const config = state.status?.orca || {};
  const runtime = state.orcaRuntime || {};
  const launchKind = runtime.gatewayMounted === true ? '已挂载' : runtime.gatewayMounted === false ? '未挂载'
    : runtime.launchedWithGateway ? '已下发启动环境，未验证' : '未报告';
  const installed = runtime.installed !== false;
  const gatewayRunning = (state.gateway || state.status?.gateway)?.running;
  const cliPath = runtime.executable || config.executablePath;
  const disabledReason = !installed ? '未找到 Orca CLI' : config.enabled && !gatewayRunning ? '本地网关未运行' : null;
  actions.replaceChildren(clientButton(ctx, '刷新', () => ctx.reload('orca'), { icon: 'refresh', title: '静默刷新 Orca 状态' }));
  root.replaceChildren(
    clientOverview(ctx, {
      target: 'orca', enabled: config.enabled, description: '/orca',
      actions: [clientButton(ctx, config.enabled ? '以网关模式唤起 Orca' : '唤起 Orca', () => openOrca(ctx),
        { icon: 'external', tone: 'btn-accent', disabled: !!disabledReason, title: disabledReason })],
      metrics: [
        { label: '客户端状态', chip: { text: runtime.running ? '运行中' : runtime.running === false ? '未运行' : '未确认', tone: runtime.running ? 'chip-ok' : '' }, value: runtime.pid ? `PID ${runtime.pid}` : null, mono: true },
        { label: 'Orca 版本', value: runtime.version ? `v${runtime.version}` : '—', mono: !!runtime.version },
        { label: '网关环境', value: launchKind },
      ],
      notice: runtime.error ? el('p', { class: 'client-empty', text: runtime.error }) : null,
    }),
    contextSettingsPanel(ctx, config),
    renderModels(ctx, 'orca', config.defaultModel || ''),
    clientPanel(ctx, '本机目录', [
      clientPathBar(ctx, 'Orca CLI 路径', cliPath, [
        clientButton(ctx, '选择 orca.exe', async () => { if (await ctx.api.pickOrcaExecutable({})) await ctx.reload('orca'); }, { icon: 'folder' }),
        clientButton(ctx, '打开所在目录', async () => {
          const result = await ctx.api.openOrcaFolder();
          if (!result.ok) throw new Error(result.error || '无法打开 Orca CLI 所在目录');
        }, { icon: 'folder', disabled: !cliPath, title: !cliPath ? '未找到 Orca CLI' : null }),
        config.executablePath ? clientButton(ctx, '恢复自动检测', async () => { await ctx.api.pickOrcaExecutable({ reset: true }); await ctx.reload('orca'); }) : null,
      ]),
    ], { description: config.executablePath ? '手动指定' : '自动检测 resources/bin/orca.exe' }),
  );
}
