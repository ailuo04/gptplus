import { requestStatusDetails, requestStatusHint } from '../request-status.js';
import { createSelectPicker } from '../app.js';
import {
  CLIENT_NAMES,
  CLIENT_ORDER,
  normalizeClientList,
  providerHasClient,
  modelHasClient,
  clientButton,
  clientSwitch,
} from './client-ui.js';
import { launchAgy } from './antigravity.js';
import { openOrca } from './orca.js';

// 主页：把「提供商 → 本地网关 → 三路客户端」的接线放在首屏，
// 下面接着是最近请求、今日流量、提供商清单和常用入口。所有数据都来自已有状态快照。

const viewState = {
  injectBusy: false,
};

// 首屏底部的「重启 ChatGPT」采用两段式确认：第一次点击只把按钮切成确认态，
// 6 秒内再点一次才真正结束并重启客户端，避免在首屏误触直接关掉 ChatGPT。
const RELAUNCH_CONFIRM_MS = 6000;
const RELAUNCH_ACTION_TEXT = '重启 ChatGPT';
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
  const modelTotal = models.length || Number(status.models) || 0;
  const enabledModels = models.length
    ? models.filter((m) => m.enabled).length
    : Number(status.modelsEnabled) || 0;
  const clientScopedCounts = {};
  const clientProviderCounts = {};
  for (const cid of CLIENT_ORDER) {
    clientScopedCounts[cid] = models.length
      ? models.filter((m) => m.enabled && modelHasClient(m, cid)).length
      : (typeof status.clientModels?.[cid] === 'number' ? status.clientModels[cid] : enabledModels);
    clientProviderCounts[cid] = providers.length
      ? providers.filter((p) => providerHasClient(p, cid)).length
      : (typeof status.clientProviders?.[cid] === 'number' ? status.clientProviders[cid] : providerCount);
  }
  return {
    status,
    providers,
    models,
    gateway,
    inject,
    providerCount,
    modelTotal,
    enabledModels,
    clientScopedCounts,
    clientProviderCounts,
  };
}

export function renderHome(root, ctx, actions) {
  const { el, icon, state, fmt } = ctx;

  actions.replaceChildren(
    el('button', {
      class: 'btn btn-ghost btn-sm',
      type: 'button',
      on: { click: () => ctx.reload('home') },
    }, [icon('refresh', 13), el('span', { text: '刷新总览' })]),
    codexSplitButton(ctx),
    el('button', {
      class: 'btn btn-primary',
      type: 'button',
      on: { click: () => ctx.openProviderForm(null) },
    }, [icon('plus', 13), el('span', { text: '添加提供商' })]),
  );

  root.replaceChildren(
    hero(ctx),
    peerEntry(ctx),
    el('div', { class: 'home-grid' }, [
      recentCard(ctx),
      trafficCard(ctx),
    ]),
    el('div', { class: 'home-grid home-grid-lower' }, [
      providersCard(ctx),
      shortcutsCard(ctx),
    ]),
  );
}

function peerEntry(ctx) {
  const { el, icon, state } = ctx;
  const peer = state.peer || {};
  const sharing = peer.sharing || {};
  const remote = peer.remoteSync || {};
  return el('section', { class: 'home-peer-entry' }, [
    el('div', { class: 'home-peer-mark' }, [icon('plug', 17)]),
    el('div', { class: 'home-peer-copy' }, [
      el('span', { class: 'home-peer-title', text: '对等共享' }),
      el('span', { class: 'home-peer-desc', text: '发布本机模型，或同步另一台电脑的模型；两种方式可同时使用。' }),
    ]),
    el('div', { class: 'home-peer-states' }, [
      el('span', { class: 'chip ' + (sharing.enabled ? 'chip-ok' : ''), text: '共享' + (sharing.enabled ? '已开启' : '未开启') }),
      el('span', { class: 'chip ' + (remote.enabled ? 'chip-ok' : ''), text: '自动同步' + (remote.enabled ? '已开启' : '未开启') }),
    ]),
    el('button', {
      class: 'btn btn-sm btn-accent',
      type: 'button',
      on: { click: () => ctx.openPeerSettings() },
    }, [icon('plug', 13), el('span', { text: '配置对等共享' })]),
  ]);
}

// ============ 首屏：信号链路 ============
function hero(ctx) {
  const { el, icon, state, fmt } = ctx;
  const s = chainState(ctx);
  const { gateway, inject, providerCount, modelTotal, enabledModels, models } = s;
  const injectOn = !!inject.enabled;
  const gatewayRunning = !!gateway.running;
  const agyOn = state.status?.antigravity?.enabled === true;
  const orcaOn = state.status?.orca?.enabled === true;
  const agy = state.agyRuntime;
  const orca = state.orcaRuntime;

  const healthy = providerCount > 0 && gatewayRunning && (injectOn || agyOn || orcaOn);
  const started = providerCount > 0 || gateway.enabled || injectOn || agyOn || orcaOn;
  const statusText = healthy ? '链路畅通' : started ? '等待接通' : '尚未配置';
  const statusTone = healthy ? 'chip-ok' : started ? 'chip-warn' : '';

  const lastWrite = state.status && state.status.codex && state.status.codex.lastWrite;
  const networkMode = state.network && state.network.proxyMode === 'direct' ? '直连' : '系统代理';

  const head = el('div', { class: 'home-hero-head' }, [
    el('div', { class: 'home-hero-title-group' }, [
      el('div', { class: 'home-hero-title' }, [
        el('span', { class: 'wire-eyebrow', text: 'CLIENT ROUTING WORKBENCH' }),
        el('strong', { text: '客户端独立工作台' }),
      ]),
      el('div', { class: 'home-hero-sub', text: '共用本地转发网关 · 按客户端独立绑定专属提供商、分发模型与默认模型' }),
    ]),
    el('div', { class: 'home-hero-status' }, [
      el('button', { class: 'btn btn-sm btn-ghost', type: 'button', on: { click: () => openHomeDiagnosis(ctx) } }, [
        icon('check', 12),
        el('span', { text: '一键诊断' }),
      ]),
      el('span', {
        class: `chip ${statusTone}`,
        attrs: { role: 'status' },
      }, [
        el('span', { class: 'dot ' + (healthy ? 'dot-ok' : started ? 'dot-warn' : 'dot-off') }),
        el('span', { text: statusText }),
      ]),
    ]),
  ]);

  const providerNode = chainNode(ctx, {
    step: '1 · 提供商资源池',
    tone: 'provider',
    live: providerCount > 0,
    dot: providerCount > 0 ? 'dot-ok' : 'dot-off',
    value: `${providerCount} 个`,
    detail: providerCount
      ? `共 ${modelTotal} 个模型${models.some((m) => !m.enabled) ? ` · ${models.filter((m) => !m.enabled).length} 个已停用` : ' · 支持按客户端隔离绑定'}`
      : '添加一个 Base URL 和 API Key 就能开始',
    jumpLabel: '管理',
    onJump: () => ctx.navigate('clients'),
    plateKey: 'POOL',
    plateVal: providerCount ? `${enabledModels}/${modelTotal} 已启用` : '待接入上游',
  });

  const gatewayNode = chainNode(ctx, {
    step: '2 · 本地转发网关',
    tone: 'gateway',
    live: gatewayRunning,
    pending: !gatewayRunning && !!gateway.enabled,
    dot: gatewayRunning ? 'dot-ok' : gateway.enabled ? 'dot-warn' : 'dot-off',
    value: gatewayRunning ? `运行中 :${gateway.port}` : gateway.enabled ? '已启用 · 未运行' : '未启用',
    detail: gatewayRunning
      ? gatewayAddress(gateway)
      : gateway.enabled ? '已启用，但没有监听端口；到设置页启动它' : '三路客户端独立路由的本地入口 (/v1 · /antigravity · /orca)',
    monoDetail: true,
    jumpLabel: '设置',
    onJump: () => ctx.navigate('settings'),
    plateKey: 'PROTO',
    plateVal: 'OpenAI / Anthropic',
  });

  const injectSwitch = el('button', {
    class: 'switch client-switch client-codex home-chain-switch',
    type: 'button',
    role: 'switch',
    disabled: viewState.injectBusy ? true : null,
    attrs: {
      'aria-checked': injectOn ? 'true' : 'false',
      'aria-label': '注入模型到 ChatGPT 客户端',
      'aria-busy': viewState.injectBusy ? 'true' : null,
      title: injectOn ? '关闭注入，还原官方模型' : '把启用模型写入 ChatGPT 模型清单',
    },
    on: { click: () => void toggleInject(ctx, !injectOn) },
  });

  const codexLive = gatewayRunning && injectOn;
  const agyLive = gatewayRunning && agyOn;
  const orcaLive = gatewayRunning && orcaOn;
  const codexModelsCount = s.clientScopedCounts.codex;
  const agyModelsCount = s.clientScopedCounts.antigravity;
  const orcaModelsCount = s.clientScopedCounts.orca;

  const codexBlade = channelBlade(ctx, {
    target: 'codex',
    title: 'Codex / ChatGPT',
    routeTag: '/v1',
    enabled: injectOn,
    live: codexLive,
    badge: injectOn && state.relaunchNeeded ? { text: '待重启', warn: true } : null,
    dot: codexLive ? 'dot-ok' : injectOn ? 'dot-warn' : 'dot-off',
    stateText: injectOn ? `已注入 ${codexModelsCount} 个模型` : '未注入',
    detail: injectOn
      ? (state.relaunchNeeded ? '已写入 · 重启客户端生效' : '专属清单已写入 Codex 配置')
      : '开启开关即可写入专属模型清单',
    providerCount: s.clientProviderCounts.codex,
    modelCount: codexModelsCount,
    defaultModel: inject.defaultModel || '清单首个模型',
    buttons: [
      clientButton(ctx, '专属配置', () => ctx.navigate('codex'), { icon: 'sliders', iconSize: 11, size: 'btn-xs', tone: 'btn-accent', className: 'home-blade-btn' }),
      clientButton(ctx, '+ 提供商', () => ctx.openProviderForm(null, { defaultClients: ['codex'] }), { size: 'btn-xs', className: 'home-blade-btn' }),
    ],
    switchNode: injectSwitch,
  });

  const agyBlade = channelBlade(ctx, {
    target: 'antigravity',
    title: 'Antigravity CLI',
    routeTag: '/antigravity',
    enabled: agyOn,
    live: agyLive,
    badge: agy?.installed === false
      ? { text: '未安装' }
      : agy?.version ? { text: `v${agy.version}`, mono: true } : null,
    dot: agyLive ? 'dot-ok' : agyOn ? 'dot-warn' : 'dot-off',
    stateText: agy?.installed === false
      ? '未安装 CLI'
      : agyOn
        ? (agy?.running && agy?.gatewayMode ? '网关会话运行中' : '网关接管已开启')
        : '通道未开启',
    detail: agy?.error || (agyOn ? '按需注入专属模型，不改官方登录态' : '保留官方登录态'),
    providerCount: s.clientProviderCounts.antigravity,
    modelCount: agyModelsCount,
    defaultModel: state.status?.antigravity?.defaultModel || '自动顺位',
    buttons: [
      clientButton(ctx, '专属配置', () => ctx.navigate('antigravity'), { icon: 'sliders', iconSize: 11, size: 'btn-xs', tone: 'btn-accent', className: 'home-blade-btn' }),
      clientButton(ctx, '+ 提供商', () => ctx.openProviderForm(null, { defaultClients: ['antigravity'] }), { size: 'btn-xs', className: 'home-blade-btn' }),
      clientButton(ctx, '启动 agy', () => launchAgy(ctx), {
        icon: 'play', iconSize: 11, size: 'btn-xs', className: 'home-blade-btn',
        title: '选择目录并启动 agy.exe', disabled: agy?.installed === false,
      }),
    ],
    switchNode: clientSwitch(ctx, 'antigravity', agyOn),
  });

  const orcaBlade = channelBlade(ctx, {
    target: 'orca',
    title: 'Orca',
    routeTag: '/orca',
    enabled: orcaOn,
    live: orcaLive,
    badge: orca?.installed === false
      ? { text: '未安装' }
      : orca?.installed
        ? { text: `${orca.running ? '在线' : '离线'}${orca.version ? ` · v${orca.version}` : ''}`, mono: !!orca.version, ok: !!orca.running }
        : null,
    dot: orcaLive ? 'dot-ok' : orcaOn ? 'dot-warn' : 'dot-off',
    stateText: orca?.installed === false
      ? '未安装 Orca'
      : orcaOn
        ? (orca?.launchedWithGateway ? '网关环境已下发' : '网关通道已开启')
        : '通道未开启',
    detail: orca?.error || (orcaOn ? '独立模型路由与工作树协同' : '静默探测工作树与会话'),
    providerCount: s.clientProviderCounts.orca,
    modelCount: orcaModelsCount,
    defaultModel: state.status?.orca?.defaultModel || '自动顺位',
    buttons: [
      clientButton(ctx, '专属配置', () => ctx.navigate('orca'), { icon: 'sliders', iconSize: 11, size: 'btn-xs', tone: 'btn-accent', className: 'home-blade-btn' }),
      clientButton(ctx, '+ 提供商', () => ctx.openProviderForm(null, { defaultClients: ['orca'] }), { size: 'btn-xs', className: 'home-blade-btn' }),
      clientButton(ctx, '唤起 Orca', () => openOrca(ctx), {
        icon: 'external', iconSize: 11, size: 'btn-xs', className: 'home-blade-btn',
        title: '显式唤起 Orca 桌面窗口', disabled: orca?.installed === false,
      }),
    ],
    switchNode: clientSwitch(ctx, 'orca', orcaOn),
  });

  const linkA = chainLink(ctx, providerCount > 0 && gatewayRunning);
  const next = nextStep(ctx);

  const foot = el('div', { class: 'home-hero-foot' }, [
    el('div', { class: 'home-hero-meta' }, [
      el('span', { class: 'home-meta-item' }, [icon('plug', 12), el('span', { text: `上游网络 · ${networkMode}` })]),
      el('span', { class: 'home-meta-sep', text: '·' }),
      el('span', { class: 'home-meta-item' }, [
        icon('code', 12),
        el('span', {
          text: lastWrite && lastWrite.ok
            ? `最后写入 ${fmt.rel(lastWrite.at)}`
            : injectOn ? '模型清单已写入 Codex 配置' : '尚未写入 Codex 配置',
        }),
      ]),
    ]),
    el('button', {
      class: 'home-hero-link',
      type: 'button',
      on: { click: () => ctx.navigate('settings') },
    }, [el('span', { text: healthy ? '查看网关设置' : '检查网关设置' }), icon('chevronDown', 12)]),
  ]);

  const nextButton = next
    ? el('button', {
        class: `btn btn-sm ${next.blocking ? 'btn-danger' : 'btn-warning'} home-next-action`,
        type: 'button',
        title: next.title || null,
        // 按钮节点先建好再绑事件：run() 需要拿到自身来切换「确认 / 重启中」文案与忙碌态。
        on: { click: () => void next.run(nextButton) },
      }, [el('span', { text: next.action })])
    : null;

  const nextBar = next
    ? el('div', { class: `home-next${next.blocking ? ' is-blocking' : ''}`, attrs: { role: next.blocking ? 'alert' : 'note' } }, [
        icon('alert', 13),
        el('span', { class: 'home-next-text', text: next.text }),
        nextButton,
      ])
    : null;

  return el('section', { class: 'home-hero', attrs: { 'aria-label': '接线总览' } }, [
    head,
    el('div', { class: 'home-workbench-layout' }, [
      el('div', { class: 'home-infra-grid' }, [providerNode, linkA, gatewayNode]),
      el('div', { class: 'home-blades-grid', attrs: { 'aria-label': '并联客户端通道' } }, [
        codexBlade,
        agyBlade,
        orcaBlade,
      ]),
    ]),
    nextBar,
    foot,
  ]);
}

/** 链路没通时只告诉用户「下一步做哪一件事」，不在页面上罗列全部步骤。 */
function nextStep(ctx) {
  const s = chainState(ctx);
  const { gateway, inject, providerCount, enabledModels } = s;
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
  if (ctx.state.relaunchNeeded) {
    // 这里必须真正重启客户端：配置已写入磁盘，但 ChatGPT 只在启动时读取一次，
    // 仅打开客户端设置不会让新配置生效。
    return {
      text: '配置已修改，需要重启 ChatGPT 客户端后生效。',
      action: RELAUNCH_ACTION_TEXT,
      title: RELAUNCH_TITLE,
      blocking: true,
      run: (button) => restartChatGpt(ctx, button),
    };
  }
  return null;
}

function chainNode(ctx, { step, tone, live, pending, dot, value, detail, monoDetail, jumpLabel, onJump, plateKey, plateVal }) {
  const { el } = ctx;
  return el('div', { class: `home-chain-node home-upstream-node is-${tone}${live ? ' is-live' : ''}${pending ? ' is-pending' : ''}` }, [
    el('div', { class: 'home-node-head' }, [
      el('span', { class: 'home-chain-eyebrow', text: step }),
      jumpLabel && onJump ? el('button', {
        class: 'home-node-jump',
        type: 'button',
        on: { click: onJump },
      }, [el('span', { text: `${jumpLabel} ›` })]) : null,
    ]),
    el('div', { class: 'home-chain-value' }, [
      el('span', { class: `dot ${dot}` }),
      el('span', { class: 'home-chain-main ellipsis', text: value }),
    ]),
    el('div', {
      class: 'home-chain-detail' + (monoDetail && live ? ' is-mono ellipsis' : ''),
      title: detail,
      text: detail,
    }),
    plateKey ? el('div', { class: 'home-node-plate' }, [
      el('span', { class: 'home-plate-key', text: plateKey }),
      el('span', { class: 'home-plate-val ellipsis', text: plateVal }),
    ]) : null,
  ]);
}

function channelBlade(ctx, {
  target,
  title,
  routeTag,
  enabled,
  live,
  badge,
  dot,
  stateText,
  detail,
  providerCount = 0,
  modelCount = 0,
  defaultModel = '',
  buttons,
  switchNode,
}) {
  const { el } = ctx;
  return el('article', {
    class: `home-blade client-${target}${enabled ? ' is-on' : ''}${live ? ' is-live' : ''}`,
  }, [
    el('header', { class: 'home-blade-top' }, [
      el('img', {
        class: 'home-blade-logo',
        attrs: { src: `./assets/clients/${target}.png`, alt: '', width: '28', height: '28' },
      }),
      el('div', { class: 'home-blade-title-wrap' }, [
        el('div', { class: 'home-blade-title-row' }, [
          el('strong', { class: 'home-blade-name', text: title || CLIENT_NAMES[target] }),
          badge ? el('span', {
            class: 'home-blade-tag'
              + (badge.mono ? ' mono' : '')
              + (badge.warn ? ' is-warn' : '')
              + (badge.ok ? ' is-ok' : ''),
            text: badge.text,
          }) : null,
        ]),
        el('span', { class: 'home-blade-route mono', text: `网关入口 ${routeTag}` }),
      ]),
      switchNode,
    ]),
    el('div', { class: 'home-blade-status-box' }, [
      el('div', { class: 'home-blade-status-line' }, [
        el('span', { class: `dot ${dot}` }),
        el('span', { class: 'home-blade-state', text: stateText }),
      ]),
      el('div', { class: 'home-blade-detail ellipsis', title: detail, text: detail }),
    ]),
    el('div', { class: 'home-blade-metrics' }, [
      el('div', { class: 'home-blade-metric' }, [
        el('span', { class: 'home-blade-metric-k', text: '绑定提供商' }),
        el('strong', { class: 'home-blade-metric-v mono', text: `${providerCount} 个` }),
      ]),
      el('div', { class: 'home-blade-metric' }, [
        el('span', { class: 'home-blade-metric-k', text: '可用模型' }),
        el('strong', { class: 'home-blade-metric-v mono', text: `${modelCount} 个` }),
      ]),
      el('div', { class: 'home-blade-metric is-wide' }, [
        el('span', { class: 'home-blade-metric-k', text: '默认模型' }),
        el('span', {
          class: 'home-blade-metric-v mono ellipsis',
          title: defaultModel,
          text: defaultModel || '自动顺位',
        }),
      ]),
    ]),
    el('footer', { class: 'home-blade-actions' }, buttons || []),
  ]);
}

function chainLink(ctx, live) {
  const { el, icon } = ctx;
  return el('div', { class: 'home-chain-link' + (live ? ' is-live' : ''), attrs: { 'aria-hidden': 'true' } }, [
    icon('chevronDown', 14),
  ]);
}

// Local checks are started when the dialog opens; the paid probe needs its own click.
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
  const { el, icon, state, fmt } = ctx;
  const now = Date.now();
  const todayKey = localDayKey(now);
  const settled = settledEntries(state);
  const today = settled.filter((entry) => localDayKey(Number(entry.at)) === todayKey);
  const tokens = today.reduce((sum, entry) => sum + tokenTotal(entry), 0);
  const success = today.filter((entry) => Number(entry.status) >= 200 && Number(entry.status) < 300).length;
  const rate = today.length ? Math.round((success / today.length) * 100) : null;
  const average = today.length
    ? today.reduce((sum, entry) => sum + (Number(entry.ms) || 0), 0) / today.length
    : 0;

  const series = lastDays(settled, state.usageTrend, 7);
  const max = Math.max(1, ...series.map((day) => day.tokens));

  const head = el('header', { class: 'card-head' }, [
    icon('activity', 14),
    el('span', { class: 'card-title', text: '今日流量' }),
    el('span', { class: 'card-desc', text: '本地网关' }),
  ]);

  const body = el('div', { class: 'card-body home-traffic-body' }, [
    el('div', { class: 'home-traffic-main' }, [
      el('span', { class: 'home-traffic-value nums', text: compactNumber(tokens) }),
      el('span', { class: 'home-traffic-unit', text: 'Token' }),
    ]),
    el('div', { class: 'home-traffic-metrics' }, [
      metric(el, '请求', String(today.length)),
      metric(el, '成功率', rate === null ? '—' : `${rate}%`),
      metric(el, '平均耗时', today.length ? fmt.dur(average) : '—'),
    ]),
    el('div', {
      class: 'home-spark',
      attrs: { role: 'img', 'aria-label': '最近七天 Token 用量' },
    }, series.map((day) => el('div', { class: 'home-spark-col' }, [
      el('div', { class: 'home-spark-track' }, [
        el('div', {
          class: 'home-spark-bar' + (day.tokens > 0 ? '' : ' is-zero'),
          style: { height: `${day.tokens > 0 ? Math.max(8, Math.round((day.tokens / max) * 100)) : 3}%` },
          title: `${day.label} · ${compactNumber(day.tokens)} Token · ${day.requests} 次请求`,
        }),
      ]),
      el('span', { class: 'home-spark-label', text: day.label }),
    ]))),
    today.length
      ? el('div', { class: 'home-traffic-note', text: '统计来自网关终结记录，与使用量页一致' })
      : el('div', { class: 'home-traffic-note is-empty', text: '今天还没有请求：在 ChatGPT 里发起一次对话即可看到流量' }),
    el('div', { class: 'home-card-foot' }, [
      el('button', {
        class: 'btn btn-sm btn-ghost',
        type: 'button',
        on: { click: () => ctx.navigate('usage') },
      }, [el('span', { text: '查看使用量' }), icon('chevronDown', 12)]),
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

/** 最近 N 天：优先用主进程趋势，缺日补零。 */
function lastDays(settled, trend, days) {
  const keys = [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    keys.push({ key: localDayKey(d.getTime()), label: `${d.getMonth() + 1}/${d.getDate()}` });
  }
  const known = new Map();
  if (Array.isArray(trend) && trend.length) {
    for (const row of trend) known.set(String(row.day || ''), { tokens: row.tokens, requests: row.requests });
  } else {
    for (const entry of settled) {
      const key = localDayKey(Number(entry.at));
      const current = known.get(key) || { tokens: 0, requests: 0 };
      current.tokens += tokenTotal(entry);
      current.requests += 1;
      known.set(key, current);
    }
  }
  return keys.map(({ key, label }) => {
    const row = known.get(key) || { tokens: 0, requests: 0 };
    return { label, tokens: Number(row.tokens) || 0, requests: Number(row.requests) || 0 };
  });
}

// ============ 提供商清单 ============
function providersCard(ctx) {
  const { el, icon, state } = ctx;
  const providers = state.providers || [];
  const visible = providers.slice(0, 4);
  const totalModels = providers.reduce((sum, p) => sum + (p.models || []).length, 0);

  const head = el('header', { class: 'card-head' }, [
    icon('server', 14),
    el('span', { class: 'card-title', text: '提供商' }),
    el('span', { class: 'card-desc', text: providers.length ? `${providers.length} 个 · ${totalModels} 个模型` : '还没有接入任何接口' }),
    el('span', { class: 'right' }),
    el('button', {
      class: 'btn btn-sm btn-ghost',
      type: 'button',
      on: { click: () => ctx.navigate('clients') },
    }, [el('span', { text: '在客户端管理' })]),
  ]);

  const list = visible.length
    ? el('ul', { class: 'home-provider-list' }, visible.map((provider) => {
      const models = provider.models || [];
      const enabled = models.filter((m) => m.enabled !== false).length;
      const scopedClients = normalizeClientList(provider.clients);
      return el('li', { class: 'home-provider-row' + (provider.enabled === false ? ' is-off' : '') }, [
        el('span', { class: 'dot ' + (provider.enabled === false ? 'dot-off' : enabled ? 'dot-ok' : 'dot-warn') }),
        el('div', { class: 'home-provider-main' }, [
          el('div', { class: 'home-provider-title-line' }, [
            el('span', { class: 'home-provider-name ellipsis', text: provider.name || '(未命名)' }),
            el('span', { class: 'home-provider-clients' }, scopedClients.map((cid) => el('span', {
              class: `client-mini-badge client-${cid}`,
              text: cid === 'antigravity' ? 'AGY' : CLIENT_NAMES[cid],
            }))),
          ]),
          el('span', { class: 'home-provider-url mono ellipsis', title: provider.baseUrl || '', text: provider.baseUrl || '未填写 Base URL' }),
        ]),
        el('span', { class: 'home-provider-count', text: `${enabled}/${models.length} 个模型` }),
        el('button', {
          class: 'btn btn-icon home-provider-edit',
          type: 'button',
          title: `编辑「${provider.name || '未命名'}」`,
          attrs: { 'aria-label': `编辑提供商 ${provider.name || '未命名'}` },
          on: { click: () => ctx.openProviderForm(provider.id) },
        }, [icon('pencil', 13)]),
      ]);
    }))
    : el('div', { class: 'home-provider-empty' }, [
        el('span', { text: '还没有提供商。添加第一个接口后，模型会出现在这里并流向网关。' }),
        el('button', {
          class: 'btn btn-sm btn-primary',
          type: 'button',
          on: { click: () => ctx.openProviderForm(null) },
        }, [icon('plus', 13), el('span', { text: '添加提供商' })]),
      ]);

  return el('section', { class: 'card home-providers' }, [head, list]);
}

// ============ 快捷入口 ============
function shortcutsCard(ctx) {
  const { el, icon, state } = ctx;
  const gateway = state.gateway || (state.status && state.status.gateway) || {};
  const address = gateway.running ? gatewayAddress(gateway) : '';

  const action = (iconName, title, desc, onClick, disabled) => el('button', {
    class: 'home-shortcut',
    type: 'button',
    disabled: disabled ? true : null,
    on: { click: onClick },
  }, [
    el('span', { class: 'home-shortcut-icon' }, [icon(iconName, 14)]),
    el('span', { class: 'home-shortcut-copy' }, [
      el('span', { class: 'home-shortcut-title', text: title }),
      el('span', { class: 'home-shortcut-desc', text: desc }),
    ]),
    el('span', { class: 'home-shortcut-arrow' }, [icon('chevronDown', 12)]),
  ]);

  return el('section', { class: 'card home-shortcuts' }, [
    el('header', { class: 'card-head' }, [
      icon('plug', 14),
      el('span', { class: 'card-title', text: '快捷入口' }),
    ]),
    el('div', { class: 'home-shortcut-list' }, [
      action('copy', '复制网关地址', address || '网关运行时可用', () => void ctx.copyText(address, '网关地址'), !address),
      action('folder', '打开 Codex 配置目录', '查看模型清单与配置文件', () => void openCodexFolder(ctx)),
      action('box', '管理注入的模型', '启停、排序与默认模型', () => ctx.navigate('codex')),
      action('server', '网关与端口设置', '开关、端口、探活与还原注入', () => ctx.navigate('settings')),
    ]),
  ]);
}

async function openCodexFolder(ctx) {
  try {
    const res = await ctx.api.openCodexFolder();
    if (res && res.ok) ctx.toast('已在资源管理器中打开 Codex 配置目录', 'ok');
    else ctx.toast(`打开目录失败：${(res && res.error) || '未知错误'}`, 'error');
  } catch (err) {
    ctx.toastError(err, '打开 Codex 目录失败');
  }
}

async function openCodexConfig(ctx) {
  try {
    const res = await ctx.api.openCodexConfig();
    if (res && res.ok) ctx.toast('已用默认编辑器打开 Codex 配置文件', 'ok');
    else ctx.toast(`打开配置文件失败：${(res && res.error) || '未知错误'}`, 'error');
  } catch (err) {
    ctx.toastError(err, '打开 Codex 配置文件失败');
  }
}

async function openCodexAgents(ctx) {
  try {
    const res = await ctx.api.openCodexAgents();
    if (res && res.ok) ctx.toast('已打开 AGENTS.md', 'ok');
    else ctx.toast(`打开 AGENTS.md 失败：${(res && res.error) || '未知错误'}`, 'error');
  } catch (err) {
    ctx.toastError(err, '打开 AGENTS.md 失败');
  }
}

// 右上角 Codex 入口：主按钮打开配置文件夹，右侧小箭头展开菜单，点菜单外或按 Esc 收起。
function codexSplitButton(ctx) {
  const { el, icon } = ctx;
  let open = false;

  const menuItem = (iconName, label, run) => el('button', {
    class: 'codex-split-item',
    type: 'button',
    attrs: { role: 'menuitem' },
    on: { click: () => { setOpen(false); run(); } },
  }, [
    icon(iconName, 12),
    el('span', { class: 'codex-split-item-label', text: label }),
  ]);

  const menu = el('div', {
    class: 'codex-split-menu',
    attrs: { role: 'menu', 'aria-label': '选择打开 Codex 配置的方式' },
  }, [
    menuItem('folder', '打开配置文件夹', () => void openCodexFolder(ctx)),
    menuItem('code', '打开配置文件', () => void openCodexConfig(ctx)),
    menuItem('message', '打开 AGENTS.md', () => void openCodexAgents(ctx)),
  ]);

  const caret = el('button', {
    class: 'codex-split-caret',
    type: 'button',
    attrs: { 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': '选择打开 Codex 配置的方式' },
    on: { click: () => setOpen(!open) },
  }, [icon('chevronDown', 12)]);

  const wrapper = el('div', { class: 'codex-split' }, [
    el('button', {
      class: 'btn btn-ghost btn-sm codex-split-main',
      type: 'button',
      title: '默认打开 Codex 配置文件夹，右侧菜单可打开配置文件或 AGENTS.md',
      on: { click: () => void openCodexFolder(ctx) },
    }, [icon('folder', 13), el('span', { text: 'Codex 配置' })]),
    caret,
    menu,
  ]);

  function setOpen(next) {
    open = next;
    wrapper.classList.toggle('is-open', open);
    caret.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      document.addEventListener('pointerdown', onOutside, true);
      document.addEventListener('keydown', onKey, true);
    } else {
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onKey, true);
    }
  }
  function onOutside(event) {
    if (!wrapper.contains(event.target)) setOpen(false);
  }
  function onKey(event) {
    if (event.key === 'Escape') setOpen(false);
  }
  return wrapper;
}

// ============ 动作 ============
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
  setNextActionLabel(button, RELAUNCH_ACTION_TEXT);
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
    setNextActionLabel(button, RELAUNCH_ACTION_TEXT);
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

