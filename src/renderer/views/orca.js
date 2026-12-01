import { renderModels } from './models.js';
import { clientButton, clientPanel, clientOverview, clientConfirm, clientPathBar } from './client-ui.js';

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
    renderModels(ctx, 'orca', config.defaultModel || ''),
    clientPanel(ctx, '本机参数与目录', [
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
