import { renderModels } from './models.js';
import {
  clientButton,
  clientPanel,
  clientOverview,
  clientPathBar,
  formatContextBadge,
  contextPresetChips,
} from './client-ui.js';

const AGY_PRESETS = [
  { label: '默认', value: null },
  { label: '200K', value: 200_000 },
  { label: '400K', value: 400_000 },
  { label: '1M', value: 1_000_000 },
  { label: '2M', value: 2_000_000 },
];

const viewState = { draft: null, error: '', busy: false };

export async function launchAgy(ctx) {
  const result = await ctx.api.launchAgy();
  if (!result) return;
  ctx.toast(result.gatewayMode ? '已启动 agy · 网关模式' : '已启动 agy · 官方模式', 'ok');
  await ctx.reload(ctx.state.view);
}

async function saveAgyLimits(ctx, contextInput, compactInput) {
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
  const compactText = String(viewState.draft?.autoCompactThreshold ?? compactInput.value ?? '');

  viewState.error = '';
  viewState.busy = true;
  try {
    await ctx.api.setAgyContextWindow({ client: 'antigravity', windowTokens });
    const next = await ctx.api.setAgyAutoCompact(compactText);
    ctx.state.status = next;
    viewState.draft = null;
    ctx.toast('Antigravity 整体上下文与自动压缩设置已保存', 'ok');
    ctx.renderChrome?.();
    ctx.renderCurrent?.(true, { preserveScrollTop: true });
  } catch (err) {
    viewState.error = ctx.describeError(err, '保存 Antigravity 上下文设置失败');
    ctx.toastError(err, '保存 Antigravity 上下文设置失败');
    ctx.renderCurrent?.(true, { preserveScrollTop: true });
  } finally {
    viewState.busy = false;
  }
}

function contextSettingsPanel(ctx, config) {
  const { el } = ctx;
  const sourceKey = `${config.contextWindow ?? ''}|${config.autoCompactThreshold ?? ''}`;
  if (!viewState.draft || (!viewState.draft.dirty && viewState.draft.sourceKey !== sourceKey)) {
    viewState.draft = {
      sourceKey,
      dirty: false,
      contextWindow: config.contextWindow == null ? '' : String(config.contextWindow),
      autoCompactThreshold: config.autoCompactThreshold ?? '',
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
      style: 'width:146px',
    },
    on: {
      input: (e) => {
        draft.contextWindow = e.target.value;
        draft.dirty = true;
        viewState.error = '';
      },
    },
  });

  const compactInput = el('input', {
    class: 'input mono',
    type: 'text',
    value: draft.autoCompactThreshold,
    attrs: {
      'aria-label': '自动压缩阈值',
      placeholder: '例如 80% 或 120K',
      spellcheck: 'false',
      style: 'width:146px',
    },
    on: {
      input: (e) => {
        draft.autoCompactThreshold = e.target.value;
        draft.dirty = true;
        viewState.error = '';
      },
    },
  });

  let presetsSlot = el('span');
  const syncPresets = () => {
    const next = contextPresetChips(ctx, AGY_PRESETS, contextInput.value, (picked) => {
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
    class: `chip mono client-context-badge${config.contextWindow ? ' chip-antigravity' : ''}`,
    text: formatContextBadge(config.contextWindow),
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
          text: 'Antigravity 通道下所有模型共用此整体上下文总量（独立于 Codex 与 Orca），切换模型容量不变；留空使用默认值。新启动的 agy 会话生效，可用 /context 核对。',
        }),
        viewState.error ? el('div', { class: 'hint-error', text: viewState.error }) : null,
      ]),
      el('div', { class: 'setting-ctl limits-controls' }, [
        el('label', { class: 'client-field' }, [el('span', { text: '上下文窗口 Token' }), contextInput]),
        el('label', { class: 'client-field' }, [el('span', { text: '自动压缩阈值' }), compactInput]),
        clientButton(ctx, '保存设置', () => saveAgyLimits(ctx, contextInput, compactInput), {
          tone: 'btn-accent',
          icon: 'check',
          disabled: viewState.busy,
        }),
      ]),
    ]),
  ], { tone: 'antigravity', trailing: badge, className: 'client-context-panel' });
}

export function renderAntigravity(root, ctx, actions) {
  const { el, state } = ctx;
  const runtime = state.agyRuntime;
  const agyConfig = state.status?.antigravity || {};
  const enabled = agyConfig.enabled;
  const envInjected = enabled && runtime?.envInjected;
  actions.replaceChildren(clientButton(ctx, '刷新', () => ctx.reload('antigravity'), { icon: 'refresh' }));
  root.replaceChildren(
    clientOverview(ctx, {
      target: 'antigravity', enabled, description: '/antigravity',
      actions: [clientButton(ctx, '选目录启动 agy', () => launchAgy(ctx), { icon: 'play', tone: 'btn-accent', disabled: runtime?.installed === false })],
      metrics: [
        { label: '全局环境', chip: { text: envInjected ? '已写入' : '未写入', tone: envInjected ? 'chip-ok' : '' },
          value: envInjected ? runtime.running ? `PID ${runtime.pid}` : '任意终端启动直连' : enabled ? '未确认用户环境' : '官方直连' },
        { label: 'CLI 版本', value: runtime?.version ? `v${runtime.version}` : (runtime?.installed ? '已安装' : '—'), mono: !!runtime?.version },
        { label: '网关路由', value: enabled ? '本地网关 (/antigravity)' : '官方直连 (不改登录态)' },
      ],
      notice: runtime?.error ? el('p', { class: 'client-empty', text: runtime.error }) : null,
    }),
    contextSettingsPanel(ctx, agyConfig),
    renderModels(ctx, 'antigravity', agyConfig.defaultModel || ''),
    clientPanel(ctx, '本机目录', [
      clientPathBar(ctx, '配置目录', runtime?.configDir, [clientButton(ctx, '打开配置目录', async () => {
        const result = await ctx.api.openAgyFolder();
        if (!result.ok) throw new Error(result.error || '无法打开配置目录');
      }, { icon: 'folder' })]),
      runtime?.executable ? clientPathBar(ctx, 'CLI', runtime.executable) : null,
    ]),
  );
}
