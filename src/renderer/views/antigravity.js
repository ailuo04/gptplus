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
      el('div', { class: 'setting-desc', text: '留空使用默认值。下次从 gpt++ 以网关模式启动时生效，可用 /context 查看；不会改变上下文窗口。' }),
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
  const alive = runtime?.running;
  const info = !runtime ? '尚未探测' : alive ? `PID ${runtime.pid} · ${runtime.gatewayMode ? '网关模式' : '官方模式'}` : runtime.error ? null : '未由 gpt++ 启动';
  actions.replaceChildren(clientButton(ctx, '刷新', () => ctx.reload('antigravity'), { icon: 'refresh' }));
  root.replaceChildren(
    clientOverview(ctx, {
      target: 'antigravity', enabled, description: '/antigravity',
      actions: [clientButton(ctx, '选目录启动 agy', () => launchAgy(ctx), { icon: 'play', tone: 'btn-accent', disabled: runtime?.installed === false })],
      metrics: [
        { label: '会话状态', chip: { text: alive ? '运行中' : runtime?.installed === false ? '未安装' : runtime?.installed ? '就绪' : '未确认', tone: alive ? 'chip-ok' : runtime?.installed === false ? 'chip-warn' : '' }, value: info },
        { label: 'CLI 版本', value: runtime?.version ? `v${runtime.version}` : (runtime?.installed ? '已安装' : '—'), mono: !!runtime?.version },
        { label: '下次启动路由', value: enabled ? '本地网关 (/antigravity)' : '官方直连 (不改登录态)' },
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
