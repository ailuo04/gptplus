import { renderProviders } from './providers.js';
import { renderModels } from './models.js';
import { clientButton, clientPanel, clientOverview, clientConfirm, backupPicker, clientPathBar, modelHasClient } from './client-ui.js';

const DOCUMENTS = ['GEMINI.md', 'AGENTS.md', 'hooks.json', 'mcp_config.json'];
const drafts = new Map();
let workspace = null;
let scope = 'global';
let name = DOCUMENTS[0];
let settingsMode = 'form';

export async function launchAgy(ctx) {
  const result = await ctx.api.launchAgy();
  if (!result) return;
  ctx.toast(result.gatewayMode ? '已启动 agy · 网关模式' : '已启动 agy · 官方模式', 'ok');
  await ctx.reload(ctx.state.view);
}

function configEditor(ctx, doc, key, options) {
  const { el } = ctx;
  const { filename, scope, update, form } = options;
  if (!doc) return el('p', { class: 'hint', text: '尚未读取配置' });
  const draft = drafts.get(key) || { text: doc.text, revision: doc.revision };
  const edited = (text) => { draft.text = text; drafts.set(key, draft); };
  const payload = { name: filename, scope, revision: draft.revision };
  let object;
  if (form) {
    try { object = JSON.parse(draft.text.replace(/^\uFEFF/, '')); } catch { /* raw mode allows repair */ }
    if (typeof object !== 'object' || Array.isArray(object)) object = null;
  }
  const jsonFields = !object ? [] : Object.entries(object).map(([label, value]) => {
    const fieldError = el('span', { class: 'hint', attrs: { role: 'status' } });
    const input = el('input', { class: 'input mono', type: 'text', value: JSON.stringify(value), attrs: { 'aria-label': label, spellcheck: 'false' },
      on: { change: (event) => {
        try {
          Object.defineProperty(object, label, { enumerable: true, writable: true, configurable: true, value: JSON.parse(event.target.value) });
          edited(JSON.stringify(object, null, 2) + '\n');
          event.target.setCustomValidity?.(''); fieldError.textContent = '';
        } catch { event.target.setCustomValidity?.('JSON 值无效'); fieldError.textContent = 'JSON 值无效'; }
      } },
    });
    return el('label', { class: 'client-field' }, [el('span', { class: 'mono', text: label }), input, fieldError]);
  });
  const formNode = el('div', { class: 'client-form' }, jsonFields.length ? jsonFields : [el('div', { class: 'client-empty', text: '当前对象暂无键值字段；可切换到 JSON 模式直接编写。' })]);
  const editor = form && object ? formNode : el('textarea', { class: 'input client-code', value: draft.text,
    attrs: { 'aria-label': filename, spellcheck: 'false', rows: 9 }, on: { input: (event) => edited(event.target.value) } });
  return el('div', { class: 'client-panel-body' }, [
    clientPathBar(ctx, filename, doc.path),
    editor,
    el('div', { class: 'client-toolbar' }, [clientButton(ctx, '保存', async () => {
      if (formNode.querySelector?.(':invalid')) throw new Error('请先修正表单里的无效 JSON 值');
      const saved = await ctx.api.saveAgyDocument({ ...payload, text: draft.text });
      drafts.delete(key); update(saved); ctx.toast('配置已保存', 'ok');
    }, { tone: 'btn-accent', icon: 'check' }),
      drafts.has(key) ? clientButton(ctx, '放弃草稿', () => clientConfirm(ctx, '放弃草稿', '未保存的改动将丢失。', () => {
        drafts.delete(key); update(doc);
      })) : null,
      backupPicker(ctx, doc, async (id) => {
        const restored = await ctx.api.restoreAgySnapshot({ ...payload, id });
        drafts.delete(key); update(restored); ctx.toast('配置已恢复', 'ok');
      }),
      filename === 'mcp_config.json' ? clientButton(ctx, '从 Codex 同步 MCP', () => clientConfirm(ctx, '从 Codex 同步 MCP',
        '仅添加可直接迁移的新 STDIO 条目；同名、停用或需要凭据和额外权限字段的条目不覆盖。请核对命令和参数后再启动客户端。', async () => {
          if (drafts.has(key)) throw new Error('请先保存或放弃当前草稿');
          const result = await ctx.api.syncAgyMcp(payload); update(result);
          ctx.toast(`新增 ${result.added} 项，跳过 ${result.skipped.length} 项`, 'ok');
        }), { icon: 'plug' }) : null]),
  ]);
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
  const scopedModels = (state.models || []).filter((m) => m.enabled && modelHasClient(m, 'antigravity'));
  const alive = runtime?.running;
  const info = runtime?.error || (!runtime ? '尚未探测' : alive ? `PID ${runtime.pid} · ${runtime.gatewayMode ? '网关模式' : '官方模式'}` : '未由 gpt++ 启动');
  actions.replaceChildren(clientButton(ctx, '刷新', () => ctx.reload('antigravity'), { icon: 'refresh' }),
    clientButton(ctx, '选目录启动 agy', () => launchAgy(ctx), { icon: 'play', tone: 'btn-accent', disabled: runtime?.installed === false }));
  const scopeHost = el('div', { class: 'client-panel-body' });
  let reading = 0;
  async function paintScope() {
    const gen = ++reading;
    const chosenScope = scope;
    const key = `${scope}:${workspace || ''}:${name}`;
    const filename = name;
    if (chosenScope === 'workspace' && !workspace) {
      scopeHost.replaceChildren(el('div', { class: 'client-empty', text: '请点击上方「选择工作区」定位项目目录（读取其下 .agents 配置）。' })); return;
    }
    scopeHost.replaceChildren(el('p', { class: 'hint', text: '正在读取配置…' }));
    try {
      const doc = await ctx.api.getAgyDocument({ name: filename, scope: chosenScope });
      if (reading !== gen) return;
      const repaint = (next) => {
        if (reading !== gen) return;
        const skills = doc.skills || [];
        scopeHost.replaceChildren(configEditor(ctx, next, key, { filename, scope: chosenScope, update: repaint }),
          el('div', { class: 'client-skills-bar' }, [
            el('span', { class: 'client-file-tag', text: 'SKILLS' }),
            ...(skills.length
              ? skills.map((skill) => el('span', { class: 'chip mono', text: skill }))
              : [el('span', { class: 'hint', text: '此作用域下暂无已安装的 Skills' })]),
          ]));
      };
      repaint(doc);
    } catch (error) {
      if (reading === gen) scopeHost.replaceChildren(el('p', { class: 'hint', text: ctx.describeError(error) }));
    }
  }
  const settings = el('div', { class: 'client-panel-body' });
  const modeSwitch = el('div', { class: 'client-seg', attrs: { role: 'group', 'aria-label': '设置编辑模式' } });
  function paintSettings(doc = state.agySettings) {
    state.agySettings = doc;
    modeSwitch.replaceChildren(...['form', 'json'].map((mode) =>
      el('button', { class: `client-seg-btn${mode === settingsMode ? ' is-active' : ''}`,
        type: 'button', attrs: { 'aria-pressed': String(mode === settingsMode) }, text: mode === 'form' ? '表单' : 'JSON',
        on: { click: () => { settingsMode = mode; paintSettings(); } } })));
    settings.replaceChildren(configEditor(ctx, doc, 'settings', {
      filename: 'settings.json', scope: 'global', update: paintSettings, form: settingsMode === 'form',
    }));
  }
  const scopeSelect = el('select', { class: 'input', value: scope, attrs: { 'aria-label': 'Antigravity 配置作用域' },
    on: { change: (event) => { scope = event.target.value; void paintScope(); } } }, [
    el('option', { value: 'global', text: '全局 · ~/.gemini/config' }), el('option', { value: 'workspace', text: '工作区 · .agents' }),
  ]);
  const docSelect = el('select', { class: 'input', value: name, attrs: { 'aria-label': 'Antigravity 配置文件' },
    on: { change: (event) => { name = event.target.value; void paintScope(); } } }, DOCUMENTS.map((value) => el('option', { value, text: value })));
  root.replaceChildren(
    clientOverview(ctx, {
      target: 'antigravity', enabled, description: '按需接入 · /antigravity',
      metrics: [
        { label: '会话状态', chip: { text: alive ? '运行中' : runtime?.installed === false ? '未安装' : runtime?.installed ? '就绪' : '未确认', tone: alive ? 'chip-ok' : runtime?.installed === false ? 'chip-warn' : '' }, value: info },
        { label: 'CLI 版本', value: runtime?.version ? `v${runtime.version}` : (runtime?.installed ? '已安装' : '—'), mono: !!runtime?.version },
        { label: '专属分发模型', value: `${scopedModels.length} 个 · ${agyConfig.defaultModel || '自动顺位'}`, mono: !!agyConfig.defaultModel },
        { label: '下次启动路由', value: enabled ? '本地网关 (/antigravity)' : '官方直连 (不改登录态)' },
      ],
    }),
    clientPanel(ctx, '本机设置', [
      runtime?.executable ? clientPathBar(ctx, 'AGY.EXE', runtime.executable) : null,
      autoCompactSetting(ctx, agyConfig),
      settings,
    ], { description: 'settings.json · 保留最近 10 份快照', trailing: modeSwitch }),
    renderProviders(ctx, 'antigravity'),
    renderModels(ctx, 'antigravity', agyConfig.defaultModel || ''),
    clientPanel(ctx, '工作区与规则', [el('div', { class: 'client-toolbar' }, [scopeSelect, docSelect,
      clientButton(ctx, '选择工作区', async () => {
        const selected = await ctx.api.pickAgyWorkspace();
        if (!selected) return;
        workspace = selected; scope = scopeSelect.value = 'workspace'; await paintScope();
      }, { icon: 'folder' }), workspace && scope === 'workspace' ? el('code', { class: 'mono hint ellipsis', title: workspace, text: workspace }) : null]), scopeHost],
    { description: '切换编辑全局规则、Hooks 与 MCP 配置' }),
  );
  paintSettings();
  if (ctx.api?.getAgyDocument) void paintScope();
}
