import { renderModels } from './models.js';
import { clientButton, clientPanel, clientOverview, clientConfirm, clientPathBar } from './client-ui.js';

export async function openOrca(ctx) {
  const status = await ctx.api.openOrca();
  ctx.toast(status.activated ? '已唤起 Orca' : 'Orca 已运行，系统未确认窗口激活', status.activated ? 'ok' : 'warn');
  await ctx.reload(ctx.state.view);
}

export function renderOrca(root, ctx, actions) {
  const { el, state } = ctx;
  const config = state.status?.orca || {};
  const runtime = state.orcaRuntime || {};
  const launchKind = runtime.gatewayMounted === true ? '已挂载' : runtime.gatewayMounted === false ? '未挂载'
    : runtime.launchedWithGateway ? '已下发启动环境，未验证' : '未报告';
  const installed = runtime.installed !== false;
  const restart = clientButton(ctx, '以网关模式重启 Orca', () => clientConfirm(ctx, '以网关模式重启 Orca',
    '请先保存会话与终端任务。此操作不会更改 Codex 登录或配置。', async () => {
      await ctx.api.restartOrca(); ctx.toast('已启动新的 Orca 进程', 'ok'); await ctx.reload('orca');
    }, [], '确认重启'), { icon: 'refresh', disabled: !config.enabled || !installed || !(state.gateway || state.status?.gateway)?.running });
  actions.replaceChildren(clientButton(ctx, '刷新', () => ctx.reload('orca'), { icon: 'refresh', title: '静默刷新 Orca 状态' }));
  root.replaceChildren(
    clientOverview(ctx, {
      target: 'orca', enabled: config.enabled, description: '/orca',
      actions: [clientButton(ctx, '唤起 Orca', () => openOrca(ctx), { icon: 'external', tone: 'btn-accent', disabled: !installed }), restart],
      metrics: [
        { label: '客户端状态', chip: { text: runtime.running ? '运行中' : runtime.running === false ? '未运行' : '未确认', tone: runtime.running ? 'chip-ok' : '' }, value: runtime.pid ? `PID ${runtime.pid}` : null, mono: true },
        { label: 'Orca 版本', value: runtime.version ? `v${runtime.version}` : '—', mono: !!runtime.version },
        { label: '网关环境', value: launchKind },
      ],
      notice: runtime.error ? el('p', { class: 'client-empty', text: runtime.error }) : null,
    }),
    renderModels(ctx, 'orca', config.defaultModel || ''),
    clientPanel(ctx, '本机参数与目录', [
      clientPathBar(ctx, 'Orca CLI 路径', runtime.executable || config.executablePath, [
        clientButton(ctx, '选择 orca.exe', async () => { if (await ctx.api.pickOrcaExecutable({})) await ctx.reload('orca'); }, { icon: 'folder' }),
        config.executablePath ? clientButton(ctx, '恢复自动检测', async () => { await ctx.api.pickOrcaExecutable({ reset: true }); await ctx.reload('orca'); }) : null,
      ]),
    ], { description: config.executablePath ? '手动指定' : '自动检测 resources/bin/orca.exe' }),
  );
}
