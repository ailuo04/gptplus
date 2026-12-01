import { requestStatusDetails, requestStatusHint } from '../request-status.js';
import { createSelectPicker } from '../app.js';
import {
  CLIENT_NAMES,
  CLIENT_ORDER,
  modelHasClient,
  clientButton,
  clientSwitch,
} from './client-ui.js';
import { launchAgy } from './antigravity.js';
import { openOrca } from './orca.js';

// 总览使用状态快照展示本地网关、三路客户端和近期请求。

const viewState = {
  injectBusy: false,
};

// 首屏底部的「重启 ChatGPT」采用两段式确认：第一次点击只把按钮切成确认态，
// 6 秒内再点一次才真正结束并重启客户端，避免在首屏误触直接关掉 ChatGPT。
const RELAUNCH_CONFIRM_MS = 6000;
const RELAUNCH_ACTION_TEXT = '重启 ChatGPT';
const RELAUNCH_CARD_TEXT = '重启客户端';
const RELAUNCH_CONFIRM_TEXT = '确认重启？';
const RELAUNCH_BUSY_TEXT = '重启中…';
const RELAUNCH_TITLE = '结束并重新启动 ChatGPT.exe，让它重新读取模型清单';
const RELAUNCH_CONFIRM_TITLE = '再次点击确认：立即结束并重新启动 ChatGPT.exe';
const RELAUNCH_BUSY_TITLE = '正在结束旧的 ChatGPT 进程并重新启动，请稍候';
const REASONING_LABELS = {
  none: 'off',
  minimal: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max',
  ultra: 'ultra',
};

function reasoningLabel(value) {
  const key = String(value || '').toLowerCase();
  return REASONING_LABELS[key] || key;
}


/** 重启进行中（含确认后的 IPC 往返），阻止重复点击。 */
let relaunchBusy = false;
/** 距离真正执行重启还差一次确认。 */
let relaunchConfirmArmed = false;
/** 当前处于确认态的按钮节点：页面重绘后据此识别出旧按钮并放弃确认。 */
let relaunchConfirmButton = null;
let relaunchConfirmTimer = 0;

/** 本地时区的 YYYY-MM-DD，与使用量页保持同一种切日方式。 */
function localDayKey(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function isSettledEntry(entry) {
  if (!entry || (!entry.providerId && !entry.providerName && !entry.model)) return false;
  const at = Number(entry.at);
  const status = Number(entry.status);
  if (!Number.isFinite(at) || !Number.isFinite(status) || status <= 0) return false;
  if (entry.final === true || entry.usageRecord === true) return true;
  const message = String(entry.msg || '');
  if (/^(开始请求|上游返回 HTTP|上游拒绝可选参数|请求异常:)/.test(message)) return false;
  if (status === 200) return message.startsWith('完成 ') || !!entry.tokens || !message;
  return message.startsWith('客户端中断:') || message.startsWith('流式转发失败:') ||
    message.startsWith('上游请求失败:') || message.startsWith('上游返回失败事件:') || Number(entry.ms) > 0;
}

function tokenTotal(entry) {
  const usage = entry && entry.tokens && typeof entry.tokens === 'object' ? entry.tokens : {};
  const total = Number(usage.total_tokens);
  if (Number.isFinite(total) && total >= 0) return total;
  const input = Number(usage.input_tokens ?? usage.prompt_tokens);
  const output = Number(usage.output_tokens ?? usage.completion_tokens);
  return (Number.isFinite(input) && input > 0 ? input : 0) + (Number.isFinite(output) && output > 0 ? output : 0);
}

function settledEntries(state) {
  const source = Array.isArray(state.usage) && state.usage.length ? state.usage : state.logs;
  return (source || []).filter(isSettledEntry);
}

function compactNumber(value) {
  const n = Number(value) || 0;
  if (n >= 1000000) return `${(n / 1000000).toFixed(n >= 10000000 ? 1 : 2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 1 : 2)}K`;
  return String(Math.round(n));
}

/** 网关地址：主进程运行时会给出完整 URL，未运行时只展示端口，不编造地址。 */
function gatewayAddress(gateway) {
  if (!gateway) return '';
  if (gateway.running && gateway.url) return String(gateway.url);
  if (!gateway.port) return '';
  return gateway.enabled ? `127.0.0.1:${gateway.port}` : '';
}

function chainState(ctx) {
  const { state } = ctx;
  const status = state.status || {};
  const providers = state.providers || [];
  const models = state.models || [];
  const gateway = state.gateway || status.gateway || {};
  const inject = state.inject || status.inject || { enabled: false };
  // 快照可能还没拉全：数组为空时回落到主进程状态里的计数，避免首屏先报 0。
  const providerCount = providers.length || Number(status.providers) || 0;
  const enabledModels = models.length
    ? models.filter((m) => m.enabled).length
    : Number(status.modelsEnabled) || 0;
  const clientScopedCounts = {};
  for (const cid of CLIENT_ORDER) {
    clientScopedCounts[cid] = models.length
      ? models.filter((m) => m.enabled && modelHasClient(m, cid)).length
      : (typeof status.clientModels?.[cid] === 'number' ? status.clientModels[cid] : enabledModels);
  }
  return {
    status,
    providers,
    models,
    gateway,
    inject,
    providerCount,
    enabledModels,
    clientScopedCounts,
  };
}

export function renderHome(root, ctx, actions) {
  actions.replaceChildren(
    clientButton(ctx, '一键诊断', () => openHomeDiagnosis(ctx), { icon: 'activity' }),
    clientButton(ctx, '添加提供商', () => ctx.openProviderForm(null), { icon: 'plus', tone: 'btn-primary' }),
  );
  const { el, state } = ctx;
  const snapshot = chainState(ctx);
  const { gateway, providerCount, enabledModels, status } = snapshot;
  const mode = (state.network || status.network)?.proxyMode === 'direct' ? '直连' : '系统代理';
  const guidance = nextStep(ctx, snapshot);
  root.replaceChildren(...[
    el('section', { class: 'card gateway-strip', attrs: { 'aria-label': '本地网关' } }, [
      el('div', { class: 'gateway-strip-state' }, [
        el('span', { class: 'dot ' + (gateway.running ? 'dot-ok' : gateway.enabled ? 'dot-warn' : 'dot-off') }),
        el('strong', { text: gateway.running ? '本地网关运行中' : gateway.enabled ? '本地网关未运行' : '本地网关未启用' }),
        el('code', { class: 'mono muted ellipsis', text: (gateway.running ? gatewayAddress(gateway).replace(/\/v1\/?$/, '') : gatewayAddress(gateway)) || (gateway.port ? ':' + gateway.port : '—') }),
      ]),
      el('span', { class: 'hint gateway-strip-summary', text: `${providerCount} 个提供商 · ${enabledModels} 个启用模型 · ${mode}` }),
      el('div', { class: 'gateway-strip-actions' }, [
        clientButton(ctx, '管理提供商', () => ctx.navigate('providers'), { icon: 'box' }),
        clientButton(ctx, '网关设置', () => ctx.navigate('settings'), { icon: 'server' }),
      ]),
    ]),
    guidance ? el('div', { class: 'home-next' + (guidance.blocking ? ' is-blocking' : ''), attrs: { role: guidance.blocking ? 'alert' : 'status' } }, [
      ctx.icon('alert', 14), el('span', { class: 'grow home-next-text', text: guidance.text }),
      el('button', { class: 'btn btn-sm home-next-action' + (guidance.blocking ? ' btn-danger' : ''), type: 'button',
        title: guidance.title, on: { click: (event) => guidance.run(event?.currentTarget) },
      }, [el('span', { text: guidance.action })]),
    ]) : null,
    el('div', { class: 'home-blades' }, CLIENT_ORDER.map((target) => channelCard(ctx, target, snapshot))),
    el('div', { class: 'home-grid' }, [recentCard(ctx), trafficCard(ctx)]),
  ].filter(Boolean));
}

function channelCard(ctx, target, snapshot) {
  const { el, state } = ctx;
  const { gateway, inject, status, clientScopedCounts } = snapshot;
  const isCodex = target === 'codex';
  const isAgy = target === 'antigravity';
  const config = (isCodex ? inject : status[target]) || {};
  const runtime = isAgy ? state.agyRuntime : state.orcaRuntime;
  const label = isCodex ? 'Codex / ChatGPT' : isAgy ? 'Antigravity CLI' : 'Orca';
  const route = isCodex ? '/v1' : '/' + target;
  const live = !!config.enabled && !!gateway.running;
  const statusText = isCodex ? (config.enabled ? '已注入' : '未注入')
    : runtime?.installed === false ? '未安装' : isAgy && runtime?.version ? 'v' + runtime.version
    : runtime?.running ? '在线' : runtime?.running === false ? '未运行' : '未确认';
  const restart = () => el('button', { class: 'btn btn-sm home-client-restart', type: 'button', title: RELAUNCH_TITLE,
    data: { relaunchLabel: RELAUNCH_CARD_TEXT },
    on: { click: (event) => restartChatGpt(ctx, event?.currentTarget) } }, [el('span', { text: RELAUNCH_CARD_TEXT })]);
  const quick = isCodex ? (config.enabled || state.relaunchNeeded ? restart() : clientButton(ctx, '+ 提供商',
    () => ctx.openProviderForm(null, { defaultClients: ['codex'] })))
    : isAgy ? clientButton(ctx, '启动 agy', () => launchAgy(ctx), { disabled: runtime?.installed === false })
    : clientButton(ctx, '唤起 Orca', () => openOrca(ctx), { disabled: runtime?.installed === false });
  return el('article', { class: `card home-blade client-${target}${config.enabled ? ' is-on' : ''}` }, [
    el('div', { class: 'home-client-head' }, [
      el('img', { attrs: { src: `./assets/clients/${target}.png`, alt: '', width: '26', height: '26' } }),
      el('div', { class: 'grow' }, [el('h2', { text: label }), el('span', { class: 'hint mono', text: route + ' · ' + statusText })]),
      clientSwitch(ctx, target, config.enabled, isCodex ? () => toggleInject(ctx, !config.enabled) : null),
    ]),
    el('dl', { class: 'home-client-meta' }, [
      el('dt', { text: '可用模型' }), el('dd', { text: clientScopedCounts[target] + ' 个' }),
      el('dt', { text: '默认模型' }), el('dd', { class: 'mono ellipsis', title: config.defaultModel, text: config.defaultModel || '自动顺位' }),
    ]),
    el('p', { class: 'hint home-client-desc', text: !config.enabled ? '未接入本地网关' : !live ? '等待网关运行' :
      (isCodex && state.relaunchNeeded ? '重启客户端后应用配置' : '已接入本地网关') }),
    el('div', { class: 'home-client-actions' }, [clientButton(ctx, '配置', () => ctx.navigate(target), { tone: 'btn-accent' }), quick]),
  ]);
}

function nextStep(ctx, s) {
  const { gateway, inject, providerCount, enabledModels } = s;
  if (ctx.state.relaunchNeeded && gateway.running && inject.enabled) return restartGuidance(ctx);
  if (!providerCount) {
    return { text: '还没有提供商：先接入一个 Base URL 与 API Key。', action: '添加提供商', run: () => ctx.openProviderForm(null) };
  }
  if (!gateway.enabled) {
    return { text: '本地网关未启用，三路客户端暂不能使用这里的模型。', action: '去启用网关', run: () => ctx.navigate('settings') };
  }
  if (!gateway.running) {
    return { text: `本地网关已启用但没有运行（端口 ${gateway.port || '未设置'}）。`, action: '去启动网关', run: () => ctx.navigate('settings') };
  }
  if (!inject.enabled && !s.status.antigravity?.enabled && !s.status.orca?.enabled) {
    return enabledModels
      ? { text: `${enabledModels} 个启用模型可用；选择上方要接通的客户端。`, action: '查看客户端', run: () => ctx.navigate('clients') }
      : { text: '没有已启用的模型：先在对应客户端启用至少一个。', action: '去启用模型', run: () => ctx.navigate('clients') };
  }
  if (ctx.state.relaunchNeeded) return restartGuidance(ctx);
  return null;
}

function restartGuidance(ctx) {
  return {
    text: '配置已修改，需要重启 ChatGPT 客户端后生效。',
    action: RELAUNCH_ACTION_TEXT, title: RELAUNCH_TITLE, blocking: true,
    run: (button) => restartChatGpt(ctx, button),
  };
}

function openHomeDiagnosis(ctx) {
  const { el, icon, fmt } = ctx;
  const progress = el('div', { class: 'hint', attrs: { role: 'status' }, text: '正在检查本地网关、注入配置和模型目录…' });
  const results = el('div', { class: 'home-diagnostic-results' });
  const tests = el('div', { class: 'home-diagnostic-results' });
  const headings = { gateway: '本地网关', injection: '注入配置', picker: '客户端模型列表' };
  const badges = { ok: ['通过', 'chip-ok'], failed: ['未通过', 'chip-err'], skipped: ['未检查', 'faint'], unavailable: ['无法验证', 'chip-warn'], partial: ['部分验证', 'chip-warn'] };
  const modal = el('section', { class: 'modal', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': '一键诊断' } }, [
    el('div', { class: 'modal-head' }, [el('div', { class: 'grow' }, [el('h2', { text: '一键诊断' }),
      el('div', { class: 'modal-sub', text: '不会修改设置或重启 ChatGPT；上游测试需另外点击。' })]),
      el('button', { class: 'btn btn-icon', type: 'button', attrs: { 'aria-label': '关闭' }, on: { click: () => ctx.closeModal() } }, [icon('x', 15)])]),
    el('div', { class: 'modal-body' }, [progress, results, tests]),
    el('div', { class: 'modal-foot' }, [el('span', { class: 'right' }), el('button', { class: 'btn', type: 'button', on: { click: () => ctx.closeModal() } }, ['关闭'])]),
  ]);
  ctx.openModal(modal);
  async function run() {
    try {
      const report = await ctx.api.diagnoseHome();
      progress.textContent = '本地诊断已完成。';
      results.replaceChildren(...report.steps.map((step) => {
        const [label, tone] = badges[step.state] || badges.unavailable;
        return el('div', { class: 'home-diagnostic-step' }, [
          el('div', { class: 'home-diagnostic-heading' }, [el('strong', { text: headings[step.id] || '检查' }), el('span', { class: 'chip ' + tone, text: label })]),
          el('div', { class: 'hint', text: step.detail }),
          step.action === 'models' || step.action === 'settings' ? el('button', {
            class: 'btn btn-sm btn-ghost', type: 'button', on: { click: () => { ctx.closeModal(); ctx.navigate(step.action === 'models' ? 'codex' : 'settings'); } },
          }, [step.action === 'models' ? '打开 Codex 模型管理' : '打开网关设置']) : null,
        ]);
      }));
      if (!report.routableModels?.length) return;
      const choices = report.routableModels;
      let selectedSlug = choices[0].slug;
      const picker = createSelectPicker(ctx, {
        className: 'home-diagnostic-model-picker', ariaLabel: '选择上游测试模型', value: selectedSlug,
        options: choices.map((model) => ({
          value: model.slug, label: [model.label || model.slug, model.providerName].filter(Boolean).join(' · '),
        })),
        onChange: (value) => { selectedSlug = value; },
      });
      const message = el('div', { class: 'hint', attrs: { role: 'status' } });
      const button = el('button', { class: 'btn btn-sm', type: 'button', on: { click: async () => {
        if (button.disabled || !selectedSlug) return;
        button.disabled = picker.inert = true;
        message.textContent = '正在通过本地网关发送测试…';
        try {
          const result = await ctx.api.probeDiagnosticModel(selectedSlug);
          message.textContent = result.ok ? '上游测试通过 · ' + fmt.dur(result.latencyMs) : result.error || '上游测试未通过。';
        } catch { message.textContent = '无法运行上游测试。'; }
        finally { button.disabled = picker.inert = false; }
      } } }, ['发送测试请求']);
      tests.replaceChildren(el('div', { class: 'home-diagnostic-step' }, [
        el('strong', { text: '上游测试（可选）' }),
        el('div', { class: 'hint', text: '只发送一条固定测试提示，不发送对话内容；可能计费。' }),
        el('div', { class: 'home-diagnostic-test-controls' }, [picker, button]), message,
      ]));
    } catch { progress.textContent = '无法完成诊断，请先在设置页检查本地网关。'; }
  }
  void run();
}

const REQUEST_FAILURE = {
  'upstream-connect': '连接上游', 'upstream-response': '上游响应', 'upstream-stream': '上游流式输出',
  'client-disconnect': '客户端断开',
};
const REQUEST_RETRY = { transient: '上游瞬时错误，已重试', compat: '参数不兼容，已重试', none: '未重试' };
const RETRY_OUTCOME = { exhausted: '已达重试上限', 'output-forwarded': '已开始转发，网关未重放请求' };

function openRequestDetail(ctx, row, model, provider) {
  const { el, fmt, icon, state } = ctx;
  const status = Number(row.status);
  const metric = (value, formatter) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? formatter(value) : '未记录';
  // For older records only classify known event prefixes; never show or copy the raw upstream error.
  const oldPhase = status === 499 ? 'client-disconnect'
    : /^(流式转发失败|上游返回失败事件):/.test(row.msg || '') ? 'upstream-stream' : '';
  const retryEvent = row.requestId && !row.retryKind && (state.logs || []).find((entry) => entry.requestId === row.requestId &&
    /^上游(?:拒绝可选参数|临时错误，短暂重试一次)/.test(entry.msg || ''));
  const retry = row.retryKind || (retryEvent ? (retryEvent.msg.startsWith('上游拒绝可选参数') ? 'compat' : 'transient') : '');
  const phase = row.failureStage || oldPhase;
  const syntheticStatus = phase === 'upstream-stream' || phase === 'client-disconnect';
  const fields = [
    ['网关结果', (syntheticStatus ? '记录码 ' : 'HTTP ') + status + ' · ' + requestStatusHint(status).title],
    ['首段输出等待', metric(row.firstOutputMs, fmt.dur)],
    ['生成速度', row.estimatedUsage === true ? '未记录' : metric(row.speed, (speed) => speed.toFixed(1) + ' tok/s')],
    ['总耗时', metric(row.ms, fmt.dur)],
    ['失败阶段', status >= 200 && status < 300 ? '无' : REQUEST_FAILURE[phase] || '未记录'],
    ['重试', [REQUEST_RETRY[retry], RETRY_OUTCOME[row.retryOutcome]].filter(Boolean).join(' · ') || '未记录'],
  ];
  // Keep sharing safe even if a provider name, URL or upstream message contains credentials.
  const summary = ['gpt++ 请求摘要', ...fields.map(([label, value]) => label + '：' + value)].join('\n');
  ctx.openModal(el('section', { class: 'modal', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': '请求详情' } }, [
    el('div', { class: 'modal-head' }, [el('div', { class: 'grow' }, [el('h2', { text: '请求详情' }),
      el('div', { class: 'modal-sub', text: (model || '未知模型') + ' · ' + provider })]),
      el('button', { class: 'btn btn-icon', type: 'button', attrs: { 'aria-label': '关闭' }, on: { click: () => ctx.closeModal() } }, [icon('x', 15)])]),
    el('div', { class: 'modal-body' }, [el('dl', { class: 'home-request-details' }, fields.flatMap(([label, value]) => [
      el('dt', { text: label }), el('dd', { text: value }),
    ])), el('div', { class: 'hint', text: '首段等待可能包含模型思考；仅流式请求有首段计时。' })]),
    el('div', { class: 'modal-foot' }, [
      el('span', { class: 'hint', text: '摘要不包含模型名、渠道、密钥或对话正文。' }), el('span', { class: 'right' }),
      el('button', { class: 'btn btn-primary', type: 'button', on: { click: () => void ctx.copyText(summary, '请求摘要') } }, ['复制脱敏摘要']),
    ]),
  ]));
}

// ============ 最近请求 ============
function recentCard(ctx) {
  const { el, icon, state, fmt } = ctx;
  const rows = settledEntries(state)
    .sort((a, b) => Number(b.at || 0) - Number(a.at || 0))
    .slice(0, 5);
  const retries = new Map();
  const now = Date.now();
  const gateway = state.gateway || state.status?.gateway;
  for (const entry of state.logs || []) {
    if (!entry.requestId) continue;
    if (entry.final || entry.usageRecord) retries.delete(entry.requestId);
    else if (gateway?.running && entry.retryAt && entry.retryDeadlineAt > now
      && (!gateway.startedAt || entry.at >= gateway.startedAt)) {
      retries.delete(entry.requestId);
      retries.set(entry.requestId, entry);
    }
  }
  const latestRetry = Array.from(retries.values()).at(-1);
  const retryNotice = latestRetry ? el('div', { class: 'home-recent-retry', attrs: { role: 'status' },
    text: `网关正在重试 ${retries.size} 个请求 · 第 ${latestRetry.retryAttempt} 次，计划 ${fmt.clock(latestRetry.retryAt)} 发起`,
  }) : null;

  const head = el('header', { class: 'card-head' }, [
    icon('activity', 14),
    el('span', { class: 'card-title', text: '最近请求' }),
    el('span', { class: 'card-desc', text: rows.length ? `最近 ${rows.length} 条网关完成记录` : '网关收到请求后显示在这里' }),
    el('span', { class: 'right' }),
    el('button', {
      class: 'btn btn-sm btn-ghost',
      type: 'button',
      on: { click: () => ctx.navigate('usage') },
    }, [el('span', { text: '全部记录' })]),
  ]);

  const body = rows.length
    ? el('div', { class: 'home-recent-list' }, rows.map((row, index) => {
      const tipId = `home-recent-status-tip-${index}`;
      const model = String(row.upstreamModel || row.model || '').split('__').at(-1);
      const provider = String(row.providerName || row.providerId || '未知渠道');
      const effortKnown = Object.prototype.hasOwnProperty.call(row, 'reasoningEffort');
      const effort = row.reasoningEffort ? reasoningLabel(row.reasoningEffort) : (effortKnown ? 'default' : '');
      const requested = row.reasoningEffortRequested ? reasoningLabel(row.reasoningEffortRequested) : '';
      const effortTitle = effortKnown
        ? `Reasoning effort sent upstream: ${effort}${requested && requested !== effort ? ` (ChatGPT requested: ${requested})` : ''}`
        : '';
      return el('div', { class: 'home-recent-row' }, [
        el('span', { class: 'home-recent-time mono', text: fmt.clock(row.at) }),
        el('div', { class: 'home-recent-main' }, [
          el('button', { class: 'home-recent-model home-recent-detail-button ellipsis', type: 'button', title: '查看请求详情',
            on: { click: () => openRequestDetail(ctx, row, model, provider) }, text: model || provider }),
          el('span', { class: 'home-recent-provider ellipsis',
            title: [provider, RETRY_OUTCOME[row.retryOutcome]].filter(Boolean).join(' · '),
            text: [provider, RETRY_OUTCOME[row.retryOutcome]].filter(Boolean).join(' · '),
          }),
        ]),
        el('span', { class: 'home-recent-effort', title: effortTitle }, effort ? [
          el('span', { class: 'home-recent-effort-key', text: 'effort' }),
          el('span', { class: 'home-recent-effort-value', text: effort }),
        ] : []),
        el('span', { class: 'home-recent-ms mono', text: row.ms ? fmt.dur(row.ms) : '—' }),
        requestStatusDetails({ el }, row.status, tipId),
      ]);
    }))
    : el('div', { class: 'home-recent-empty' }, [
      el('span', { text: '还没有请求记录。在 ChatGPT 里选一个已注入的模型发起对话，这里会出现每次调用的耗时与状态。' }),
    ]);

  return el('section', { class: 'card home-recent' }, [head, retryNotice, body].filter(Boolean));
}

// ============ 今日流量 ============
function trafficCard(ctx) {
  const { el, icon, state } = ctx;
  const now = Date.now();
  const todayKey = localDayKey(now);
  const settled = settledEntries(state);
  const today = settled.filter((entry) => localDayKey(Number(entry.at)) === todayKey);
  const tokens = today.reduce((sum, entry) => sum + tokenTotal(entry), 0);
  const success = today.filter((entry) => Number(entry.status) >= 200 && Number(entry.status) < 300).length;
  const rate = today.length ? Math.round((success / today.length) * 100) : null;
  const persisted = (state.usageTrend || []).find((row) => row.day === todayKey);
  const counts = Object.fromEntries(CLIENT_ORDER.map((client) => [client,
    persisted?.clients?.[client]?.requests ?? today.filter((entry) => entry.client === client).length]));
  const requestCount = Math.max(today.length, Number(persisted?.requests) || 0);

  const head = el('header', { class: 'card-head' }, [
    icon('activity', 14),
    el('span', { class: 'card-title', text: '今日流量' }),
    el('span', { class: 'card-desc', text: '本地网关' }),
  ]);

  const body = el('div', { class: 'card-body home-traffic-body' }, [
    el('div', { class: 'home-traffic-main' }, [
      el('span', { class: 'home-traffic-value nums', text: compactNumber(Math.max(tokens, Number(persisted?.tokens) || 0)) }),
      el('span', { class: 'home-traffic-unit', text: 'Token' }),
    ]),
    el('div', { class: 'home-traffic-metrics' }, [
      metric(el, '请求', String(requestCount)),
      metric(el, '成功率', rate === null || today.length !== requestCount ? '—' : `${rate}%`),
    ]),
    el('div', { class: 'home-traffic-clients', attrs: { 'aria-label': '客户端调用分布' } }, CLIENT_ORDER.map((client) =>
      el('span', { class: `chip client-${client}` }, [el('span', { class: 'client-lamp' }),
        el('span', { text: CLIENT_NAMES[client] + ' ' + counts[client] })]))),
    el('div', { class: 'home-card-foot' }, [
      el('button', {
        class: 'btn btn-sm btn-ghost',
        type: 'button',
        on: { click: () => ctx.navigate('usage') },
      }, [el('span', { text: '查看完整使用量 ›' }), icon('chevronDown', 12)]),
    ]),
  ]);

  return el('section', { class: 'card home-traffic' }, [head, body]);
}

function metric(el, label, value) {
  return el('div', { class: 'home-metric' }, [
    el('span', { class: 'home-metric-label', text: label }),
    el('span', { class: 'home-metric-value nums', text: value }),
  ]);
}

async function toggleInject(ctx, next) {
  if (viewState.injectBusy) return;
  const s = chainState(ctx);
  const codexModels = s.clientScopedCounts.codex;
  if (next) {
    if (!codexModels) {
      ctx.toast('Codex 暂无已启用的模型：请先在 Codex 工作台启用至少一个模型', 'warn');
      ctx.navigate('codex');
      return;
    }
    if (!s.gateway.enabled) {
      ctx.toast('本地网关没有启用：ChatGPT 需要通过它访问你的模型', 'warn');
      ctx.navigate('settings');
      return;
    }
    if (!s.gateway.running) {
      ctx.toast('本地网关未运行：先到设置页启动网关再注入', 'warn');
      ctx.navigate('settings');
      return;
    }
  }
  viewState.injectBusy = true;
  try {
    const status = await ctx.api.setInject({ enabled: next });
    if (status && typeof status === 'object') {
      ctx.state.status = status;
      if (status.inject) ctx.state.inject = { ...(ctx.state.inject || {}), ...status.inject };
    }
    ctx.markRelaunchNeeded();
    const msg = next
      ? `已注入 ${codexModels} 个模型，重启 ChatGPT 客户端后生效`
      : '已还原：ChatGPT 回到官方模型';
    ctx.toast(msg, next ? 'ok' : 'warn');
    ctx.logLocal(next ? 'info' : 'warn', msg);
  } catch (err) {
    ctx.toastError(err, '修改注入状态失败');
  } finally {
    viewState.injectBusy = false;
    await ctx.reload('home');
  }
}

// ============ 重启 ChatGPT（首屏「下一步」） ============
// 真正的重启流程在 app.js：它统一负责 toast、运行日志、待重启状态复位与侧栏重绘。
// 首屏这里只负责按钮自身的两段式确认、忙碌态和结束后的重绘，避免复制一份 IPC 状态机。

/** 不用 window 也能跑（测试环境里 window 可能只是个极简替身）。 */
function relaunchSchedule(fn, ms) {
  if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') return window.setTimeout(fn, ms) || 0;
  return setTimeout(fn, ms) || 0;
}

function relaunchCancel(id) {
  if (!id) return;
  if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') window.clearTimeout(id);
  else clearTimeout(id);
}

function setNextActionLabel(button, text) {
  if (!button) return;
  const label = button.firstElementChild;
  if (label) label.textContent = text;
  else button.textContent = text;
}

function setNextActionTitle(button, text) {
  if (!button) return;
  button.setAttribute('title', text);
}

function removeButtonAttr(button, name) {
  if (!button) return;
  if (typeof button.removeAttribute === 'function') button.removeAttribute(name);
  else if (button.attributes) delete button.attributes[name];
}

/** 忙碌态：禁用按钮、标记 aria-busy、把文案切到「重启中…」。 */
function setNextActionBusy(button, busy) {
  if (!button) return;
  if (busy) {
    button.disabled = true;
    if (button.classList) {
      button.classList.remove('is-confirming');
      button.classList.add('is-busy');
    }
    button.setAttribute('aria-busy', 'true');
    setNextActionLabel(button, RELAUNCH_BUSY_TEXT);
    setNextActionTitle(button, RELAUNCH_BUSY_TITLE);
    return;
  }
  button.disabled = false;
  if (button.classList) button.classList.remove('is-busy');
  removeButtonAttr(button, 'aria-busy');
  setNextActionLabel(button, button.dataset?.relaunchLabel || RELAUNCH_ACTION_TEXT);
  setNextActionTitle(button, RELAUNCH_TITLE);
}

function clearRelaunchConfirmTimer() {
  relaunchCancel(relaunchConfirmTimer);
  relaunchConfirmTimer = 0;
}

/**
 * 放弃确认态。restoreLabel 为 false 时保留当前文案（紧接着要切「重启中…」）。
 */
function disarmRelaunchConfirm(restoreLabel = true) {
  relaunchConfirmArmed = false;
  clearRelaunchConfirmTimer();
  const button = relaunchConfirmButton;
  relaunchConfirmButton = null;
  if (!button) return;
  if (button.classList) button.classList.remove('is-confirming');
  if (restoreLabel && !relaunchBusy) {
    setNextActionLabel(button, button.dataset?.relaunchLabel || RELAUNCH_ACTION_TEXT);
    setNextActionTitle(button, RELAUNCH_TITLE);
  }
}

/** 第一次点击：只把按钮切成「确认重启？」，6 秒内没有再次点击就自动复原。 */
function armRelaunchConfirm(button) {
  relaunchConfirmArmed = true;
  relaunchConfirmButton = button || null;
  if (button) {
    if (button.classList) button.classList.add('is-confirming');
    setNextActionLabel(button, RELAUNCH_CONFIRM_TEXT);
    setNextActionTitle(button, RELAUNCH_CONFIRM_TITLE);
  }
  clearRelaunchConfirmTimer();
  relaunchConfirmTimer = relaunchSchedule(() => {
    relaunchConfirmTimer = 0;
    disarmRelaunchConfirm();
  }, RELAUNCH_CONFIRM_MS);
}

/**
 * 调真正的重启入口：优先 app.js 通过 ctx 暴露的全局流程（已经负责提示与状态复位）；
 * 只有在上下文里没有这个入口时才直接走 IPC，并自行提示。
 */
async function callRelaunch(ctx) {
  if (typeof ctx.relaunchChatGpt === 'function') {
    const ok = await ctx.relaunchChatGpt();
    return { ok: ok === true, handled: true };
  }
  if (!ctx.api || typeof ctx.api.relaunchChatGpt !== 'function') {
    throw new Error('当前环境不支持重启 ChatGPT 客户端');
  }
  const res = await ctx.api.relaunchChatGpt();
  return { ok: !!(res && res.ok), error: (res && res.error) || '', handled: false };
}

/**
 * 首屏底部的「重启 ChatGPT」：两段式确认，确认后结束并重新启动 ChatGPT.exe。
 * @param {object} ctx 视图上下文
 * @param {HTMLButtonElement} [button] 触发点的按钮节点，用于切换文案与忙碌态
 */
async function restartChatGpt(ctx, button) {
  if (relaunchBusy) return;
  // 第一次点击只进入确认态。页面重绘后按钮节点已经换了：同样必须重新确认，
  // 绝不在用户没看到「确认重启？」的新按钮上直接结束 ChatGPT 进程。
  if (!relaunchConfirmArmed || relaunchConfirmButton !== button) {
    if (relaunchConfirmArmed) disarmRelaunchConfirm();
    armRelaunchConfirm(button);
    return;
  }
  disarmRelaunchConfirm(false);
  relaunchBusy = true;
  setNextActionBusy(button, true);
  try {
    const result = await callRelaunch(ctx);
    if (result.ok) {
      // 走 app.js 的全局流程时它已经吐过提示与日志，这里不再重复一遍。
      if (!result.handled) {
        ctx.toast('已重启 ChatGPT 客户端：新的模型清单已加载', 'ok');
        ctx.logLocal('info', '已重启 ChatGPT 客户端并加载新的模型清单');
      }
    } else if (!result.handled) {
      ctx.toast(`重启失败：${result.error || '未知错误'}`, 'error');
    }
  } catch (err) {
    ctx.toastError(err, '重启 ChatGPT 失败');
  } finally {
    relaunchBusy = false;
    setNextActionBusy(button, false);
    // 无论成败都重绘首屏：成功后「配置已修改」提示应消失，失败后按钮要恢复可点。
    try {
      if (typeof ctx.reload === 'function') await ctx.reload('home');
      else if (typeof ctx.renderCurrent === 'function') ctx.renderCurrent(true);
    } catch (err) {
      ctx.toastError(err, '刷新总览失败');
    }
  }
}

