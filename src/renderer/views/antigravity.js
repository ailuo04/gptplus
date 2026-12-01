import { renderModels } from './models.js';
import { clientButton, clientPanel, clientOverview, clientPathBar } from './client-ui.js';

export async function launchAgy(ctx) {
  const result = await ctx.api.launchAgy();
  if (!result) return;
  ctx.toast(result.gatewayMode ? '已启动 agy · 网关模式' : '已启动 agy · 官方模式', 'ok');
  await ctx.reload(ctx.state.view);
}

function autoCompactSetting(ctx, config) {
  const { el } = ctx;
  const input = el('input', {
    class: 'input mono', type: 'text', value: config.autoCompactThreshold ?? '',
    attrs: { 'aria-label': '自动压缩阈值', placeholder: '例如 80% 或 120K', spellcheck: 'false' },
  });
  return el('div', { class: 'setting' }, [
    el('div', { class: 'setting-main' }, [
      el('div', { class: 'setting-title', text: '自动压缩阈值' }),
      el('div', { class: 'setting-desc', text: '留空使用默认值。网关通道开启时会同步到 Windows 当前用户环境变量；从新开的终端直接启动 agy 或从 gpt++ 启动均生效，可用 /context 查看。' }),
    ]),
    el('div', { class: 'setting-ctl' }, [input, clientButton(ctx, '保存阈值', async () => {
      const next = await ctx.api.setAgyAutoCompact(input.value);
      input.value = next.antigravity.autoCompactThreshold ?? '';
      ctx.state.status = next;
      ctx.toast('自动压缩阈值已保存', 'ok');
    }, { tone: 'btn-accent', icon: 'check' })]),
  ]);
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
    renderModels(ctx, 'antigravity', agyConfig.defaultModel || ''),
    clientPanel(ctx, '本机参数与目录', [
      autoCompactSetting(ctx, agyConfig),
      clientPathBar(ctx, '配置目录', runtime?.configDir, [clientButton(ctx, '打开配置目录', async () => {
        const result = await ctx.api.openAgyFolder();
        if (!result.ok) throw new Error(result.error || '无法打开配置目录');
      }, { icon: 'folder' })]),
      runtime?.executable ? clientPathBar(ctx, 'CLI', runtime.executable) : null,
    ]),
  );
}
