import { renderProviders } from './providers.js';
import { renderModels } from './models.js';
import { clientButton, clientPanel, clientOverview, clientConfirm, clientPathBar, modelHasClient } from './client-ui.js';

export async function openOrca(ctx) {
  const status = await ctx.api.openOrca();
  ctx.toast(status.activated ? '已唤起 Orca' : 'Orca 已运行，系统未确认窗口激活', status.activated ? 'ok' : 'warn');
  await ctx.reload(ctx.state.view);
}

function row(ctx, primary, secondary, trailing) {
  const { el } = ctx;
  return el('div', { class: 'client-data-row' }, [el('strong', { text: primary }), el('span', { class: 'hint client-path', text: secondary }), trailing]);
}

export function renderOrca(root, ctx, actions) {
  const { el, state } = ctx;
  const config = state.status?.orca || {};
  const scopedModels = (state.models || []).filter((m) => m.enabled && modelHasClient(m, 'orca'));
  const data = state.orcaData || {};
  const runtime = data.runtime || state.orcaRuntime || {};
  const trees = data.worktrees || [];
  const gitRepos = new Set((data.repos || []).filter((repo) => repo.kind !== 'folder').map((repo) => repo.id));
  const agents = (data.agents || []).filter(({ id }) => ['codex', 'antigravity'].includes(id));
  const usableParents = trees.filter((tree) => gitRepos.has(tree.repoId) && tree.branch);
  const engine = el('select', { class: 'input', value: config.defaultAgent || 'codex', attrs: { 'aria-label': '新工作树默认 Agent' } }, [
    el('option', { value: 'codex', text: 'Codex' }), el('option', { value: 'antigravity', text: 'Antigravity' }),
  ]);
  const launchKind = runtime.gatewayMounted === true ? '已挂载' : runtime.gatewayMounted === false ? '未挂载'
    : runtime.launchedWithGateway ? '已下发启动环境，未验证' : '未报告';
  const installed = runtime.installed !== false;
  const unavailable = runtime.error || (!runtime.ready ? 'Orca 运行时尚不可用。' : null);
  function empty(key, text) {
    return el('div', { class: 'client-empty', text: !state.orcaData ? '正在静默读取 Orca…'
      : data.failures?.includes(key) ? '此列表暂不可读，请刷新或检查 Orca 版本。' : unavailable || text });
  }
  function childModal() {
    const title = el('input', { class: 'input', type: 'text', attrs: { 'aria-label': '子工作树名称', maxlength: '80' }, placeholder: '子工作树名称' });
    const parent = el('select', { class: 'input', attrs: { 'aria-label': '父工作树' } }, usableParents.map((tree) =>
      el('option', { value: tree.worktreeId, text: `${tree.repo || ''} · ${tree.displayName || tree.branch}` })));
    const chosen = agents.some(({ id }) => id === config.defaultAgent) ? config.defaultAgent : agents[0]?.id;
    const agent = el('select', { class: 'input', value: chosen, attrs: { 'aria-label': '启动 Agent' } }, agents.map((item) =>
      el('option', { value: item.id, text: item.name || item.id })));
    clientConfirm(ctx, '创建子工作树并启动 Agent', '将在选定父工作树下创建独立检出；不执行仓库 setup hooks。未确认结果时请先刷新列表。', async () => {
      const result = await ctx.api.createOrcaChild({ name: title.value.trim(), parentId: parent.value, agent: agent.value });
      ctx.toast(result.launchKind ? `已创建工作树 · ${result.launchKind}` : '已创建工作树，但未确认 Agent 已启动', result.launchKind ? 'ok' : 'warn');
      await ctx.reload('orca');
    }, [title, parent, agent], '创建并启动');
  }
  actions.replaceChildren(clientButton(ctx, '刷新', () => ctx.reload('orca'), { icon: 'refresh', title: '静默刷新 Orca 状态' }),
    clientButton(ctx, '唤起 Orca', () => openOrca(ctx), { icon: 'external', tone: 'btn-accent', disabled: !installed }));
  root.replaceChildren(
    clientOverview(ctx, {
      target: 'orca', enabled: config.enabled, description: '静默读取运行状态',
      metrics: [
        { label: '客户端状态', chip: { text: runtime.running ? '运行中' : runtime.running === false ? '未运行' : '未确认', tone: runtime.running ? 'chip-ok' : '' }, value: runtime.pid ? `PID ${runtime.pid}` : null, mono: true },
        { label: 'Orca 版本', value: runtime.version ? `v${runtime.version}` : '—', mono: !!runtime.version },
        { label: '专属分发模型', value: `${scopedModels.length} 个 · ${config.defaultModel || '自动顺位'}`, mono: !!config.defaultModel },
        { label: '网关环境', value: launchKind },
      ],
      notice: runtime.error ? el('p', { class: 'client-empty', text: runtime.error }) : null,
    }),
    clientPanel(ctx, '本机设置', [
      clientPathBar(ctx, 'ORCA CLI', runtime.executable || config.executablePath || '自动检测安装路径'),
      el('div', { class: 'client-toolbar' }, [
        clientButton(ctx, '选择 orca.exe', async () => { if (await ctx.api.pickOrcaExecutable({})) await ctx.reload('orca'); }, { icon: 'folder' }),
        config.executablePath ? clientButton(ctx, '恢复自动检测', async () => { await ctx.api.pickOrcaExecutable({ reset: true }); await ctx.reload('orca'); }) : null,
        clientButton(ctx, '以网关模式重启 Orca', () => clientConfirm(ctx, '以网关模式重启 Orca', '先保存会话与终端任务。新进程仅为继承 agy 网关环境的会话启用此通道；不会更改 Codex 登录或配置。', async () => {
          await ctx.api.restartOrca(); ctx.toast('已启动新的 Orca 进程', 'ok'); await ctx.reload('orca');
        }, [], '确认重启'), { icon: 'refresh', disabled: !config.enabled || !installed || !state.gateway?.running }),
      ]),
      el('div', { class: 'client-settings-rows' }, [el('div', { class: 'setting' }, [
        el('div', { class: 'setting-main' }, [
          el('div', { class: 'setting-title', text: '新建子工作树默认 Agent' }),
          el('div', { class: 'setting-desc', text: '创建子工作树时预选的 Agent。' }),
        ]),
        el('div', { class: 'setting-ctl' }, [
          engine,
          clientButton(ctx, '保存偏好', async () => { state.status = await ctx.api.setOrcaAgent(engine.value); ctx.toast('偏好已保存', 'ok'); }, { icon: 'check', tone: 'btn-accent' }),
        ]),
      ])]),
    ], { description: '可执行文件与默认 Agent' }),
    renderProviders(ctx, 'orca'),
    renderModels(ctx, 'orca', config.defaultModel || ''),
    clientPanel(ctx, '工作树与会话', [
      el('div', { class: 'client-toolbar' }, [clientButton(ctx, '创建子 Worktree', childModal, { icon: 'plus', tone: 'btn-accent', disabled: !usableParents.length || !agents.length }),
        el('span', { class: 'hint', text: `${(data.repos || []).length} 个仓库 · ${trees.length} 个工作树` })]),
      el('div', { class: 'client-subhead', text: '已登记仓库' }),
      ...(data.repos?.length ? [el('div', { class: 'client-list' }, data.repos.map((repo) => row(ctx, repo.displayName || repo.id, repo.path, el('span', { class: 'chip mono', text: repo.kind || 'git' }))))] : [empty('repos', '尚无仓库')]),
      el('div', { class: 'client-subhead', text: '工作树与会话' }),
      ...(trees.length ? [el('div', { class: 'client-list' }, trees.map((tree) => row(ctx, tree.displayName || tree.branch || tree.path,
        `${tree.repo || ''} · ${tree.branch || '无分支'} · ${tree.status || '未知'} · ${tree.liveTerminalCount || 0} 个终端${tree.agents.length ? ' · ' + tree.agents.map((agent) => `${agent.agentType}: ${agent.state}`).join(' / ') : ''}`,
        clientButton(ctx, '打开会话', async () => {
          const result = await ctx.api.openOrcaWorkspace(tree.worktreeId);
          if (!result.activated) ctx.toast('已请求打开会话，系统未确认窗口激活', 'warn');
        }, { icon: 'external', disabled: !gitRepos.has(tree.repoId) }))))] : [empty('worktrees', '尚无工作树')]),
    ]),
    clientPanel(ctx, '端口、终端与定时任务', [
      el('div', { class: 'client-triple-grid' }, [
        el('div', { class: 'client-subbox' }, [
          el('div', { class: 'client-subhead', text: `监听端口 (${data.ports?.length || 0})` }),
          ...(data.ports?.length ? [el('div', { class: 'client-list' }, data.ports.map((port) => row(ctx, `:${port.port}`, [port.protocol, port.processName, port.pid && `PID ${port.pid}`].filter(Boolean).join(' · '))))] : [empty('ports', '没有监听端口')]),
        ]),
        el('div', { class: 'client-subbox' }, [
          el('div', { class: 'client-subhead', text: `活动终端 (${data.terminals?.length || 0})` }),
          ...(data.terminals?.length ? [el('div', { class: 'client-list' }, data.terminals.map((terminal) => row(ctx, terminal.title || terminal.handle || '终端',
            [trees.find((tree) => tree.worktreeId === terminal.worktreeId)?.displayName, terminal.agentIdentity, terminal.state].filter(Boolean).join(' · '))))] : [empty('terminals', '没有活动终端')]),
        ]),
        el('div', { class: 'client-subbox' }, [
          el('div', { class: 'client-subhead', text: `定时任务 (${data.automations?.length || 0})` }),
          ...(data.automations?.length ? [el('div', { class: 'client-list' }, data.automations.map((task) => row(ctx, task.name || task.id,
            `${task.status || (task.enabled === false ? '已停用' : task.enabled === true ? '已启用' : '状态未报告')}${task.nextRunAt ? ` · ${ctx.fmt.dateTime(task.nextRunAt)}` : ''}`)))] : [empty('automations', '没有定时任务')]),
        ]),
      ]),
    ]),
  );
}
