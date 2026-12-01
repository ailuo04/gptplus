export const CLIENT_NAMES = { codex: 'Codex', antigravity: 'Antigravity', orca: 'Orca' };
export const CLIENT_ORDER = ['codex', 'antigravity', 'orca'];

export function normalizeClientList(clients, fallbackAll = true) {
  if (!Array.isArray(clients)) return fallbackAll ? [...CLIENT_ORDER] : [];
  const seen = new Set();
  const out = [];
  for (const item of clients) {
    const id = String(item || '').trim().toLowerCase();
    if (Object.hasOwn(CLIENT_NAMES, id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function modelHasClient(model, clientId) {
  if (!model) return false;
  if (Array.isArray(model.assignedClients)) return model.assignedClients.includes(clientId);
  if (Array.isArray(model.modelClients)) return model.modelClients.includes(clientId);
  if (Array.isArray(model.providerClients)) return model.providerClients.includes(clientId);
  return true;
}

export function applyPartitionResult(ctx, res, touchesCodex = false) {
  if (res && typeof res === 'object') {
    if (Array.isArray(res.providers)) ctx.state.providers = res.providers;
    if (Array.isArray(res.models)) ctx.state.models = res.models;
    if (res.status && typeof res.status === 'object') {
      ctx.state.status = res.status;
      if (res.status.inject) ctx.state.inject = { ...(ctx.state.inject || {}), ...res.status.inject };
    }
  }
  const injectOn = !!(ctx.state.inject?.enabled || ctx.state.status?.inject?.enabled);
  if (touchesCodex && injectOn) ctx.markRelaunchNeeded?.();
  ctx.renderChrome?.();
  ctx.renderCurrent?.(true, { preserveScrollTop: true });
}

export function clientButton(ctx, text, click, options = {}) {
  const { el, icon } = ctx;
  let busy = false;
  const button = el('button', {
    class: `btn ${options.size || 'btn-sm'} ${options.tone || 'btn-ghost'}${options.className ? ` ${options.className}` : ''}`,
    type: 'button',
    title: options.title || null,
    disabled: options.disabled ? true : null,
    on: { click: async () => {
      if (busy || button.disabled) return;
      busy = true;
      button.disabled = true;
      try { await click(); } catch (error) { ctx.toastError(error, `${text}失败`); }
      finally { busy = false; button.disabled = !!options.disabled; }
    } },
  }, [options.icon ? icon(options.icon, options.iconSize || 13) : null, el('span', { text })]);
  return button;
}

export function clientPanel(ctx, title, body, { tone, trailing, description, className } = {}) {
  const { el } = ctx;
  return el('section', {
    class: `card client-panel${tone ? ` client-${tone}` : ''}${className ? ` ${className}` : ''}`,
  }, [
    el('header', { class: 'card-head' }, [tone ? el('span', { class: 'client-lamp' }) : null,
      el('h2', { class: 'card-title', text: title }), description ? el('span', { class: 'card-desc', text: description }) : null, trailing]),
    el('div', { class: 'card-body client-panel-body' }, body),
  ]);
}

export function clientOverview(ctx, { target, enabled, toggle, description, metrics, notice, actions = [] }) {
  const { el, state } = ctx;
  const gateway = state.gateway || state.status?.gateway;
  const missingModels = Array.isArray(state.models) && !state.models.some((m) => m.enabled && !m.hidden && modelHasClient(m, target));
  const warning = !notice && enabled && gateway && !gateway.running
    ? el('div', { class: 'note note-warn', attrs: { role: 'status' } }, [
        el('span', { class: 'grow', text: '通道已开启，但本地网关未运行。' }),
        clientButton(ctx, '网关设置', () => ctx.navigate('settings')),
      ])
    : !notice && enabled && missingModels
      ? el('div', { class: 'note note-warn', attrs: { role: 'status' }, text: '当前客户端没有已启用的模型，请在下方接入。' }) : null;
  return el('section', { class: `card client-overview-card client-${target}` }, [
    el('div', { class: 'client-overview-banner' }, [
      el('img', { class: 'client-overview-logo', attrs: { src: `./assets/clients/${target}.png`, alt: '', width: '32', height: '32' } }),
      el('div', { class: 'client-overview-copy' }, [el('h2', { class: 'client-overview-name', text: CLIENT_NAMES[target] }),
        el('span', { class: 'chip mono', text: description || (target === 'codex' ? '/v1' : '/' + target) })]),
      clientMetaGrid(ctx, metrics),
      el('div', { class: 'client-overview-actions' }, [
        el('div', { class: 'client-channel-control' }, [el('span', { class: 'hint', text: enabled ? '通道开启' : '通道关闭' }),
          clientSwitch(ctx, target, enabled, toggle)]),
        ...actions,
      ]),
    ]),
    notice || warning,
  ]);
}

function clientMetaGrid(ctx, items) {
  const { el } = ctx;
  return el('div', {
    class: 'client-meta-grid',
    data: { cols: String(items.length) },
  }, items.map(({ label, value, mono, chip }) =>
    el('div', { class: 'client-meta-cell' }, [
      el('span', { class: 'client-meta-label', text: label }),
      chip
        ? el('span', { class: 'client-meta-row' }, [
            el('span', { class: `chip ${chip.tone || ''}`, text: chip.text }),
            value ? el('span', { class: 'client-meta-sub' + (mono ? ' mono' : ''), title: value, text: value }) : null,
          ])
        : el('strong', { class: 'client-meta-value' + (mono ? ' mono' : ''), title: String(value || '—'), text: value || '—' }),
    ])));
}

export function clientPathBar(ctx, label, filePath, actions = []) {
  const { el, icon } = ctx;
  const text = filePath || '—';
  return el('div', { class: 'client-file-bar' }, [
    el('span', { class: 'client-file-tag', text: label }),
    el('code', { class: 'client-file-path mono', title: text, text }),
    filePath ? el('button', {
      class: 'btn btn-icon',
      type: 'button',
      title: `复制${label}`,
      attrs: { 'aria-label': `复制${label}` },
      on: { click: () => void ctx.copyText(filePath, `${label}路径`) },
    }, [icon('copy', 12)]) : null,
    ...actions,
  ]);
}

export function clientSwitch(ctx, target, enabled, action) {
  const { el } = ctx;
  return el('button', { class: `switch client-switch client-${target}`, type: 'button', role: 'switch',
    attrs: { 'aria-checked': String(!!enabled), 'aria-label': `${CLIENT_NAMES[target]} 网关通道` },
    on: { click: async (event) => {
      const button = event.currentTarget || event.target;
      if (button.disabled) return;
      button.disabled = true;
      try {
        if (action) await action();
        else {
          const next = await ctx.api.setClientChannel({ target, enabled: !enabled });
          ctx.state.status = next;
          if (Array.isArray(next?.models)) ctx.state.models = next.models;
          await ctx.reload(ctx.state.view);
        }
      } catch (error) { ctx.toastError(error, '修改通道失败'); }
      finally { button.disabled = false; }
    } },
  });
}

export function formatContextBadge(tokens, fallback = '客户端默认') {
  const n = Number(tokens);
  if (!Number.isSafeInteger(n) || n <= 0) return fallback;
  if (n >= 1_000_000) {
    return `${new Intl.NumberFormat('en', { maximumSignificantDigits: 3 }).format(n / 1_000_000)}M Token`;
  }
  if (n >= 1_000) {
    return `${new Intl.NumberFormat('en', { maximumSignificantDigits: 3 }).format(n / 1_000)}K Token`;
  }
  return `${n.toLocaleString()} Token`;
}

export function contextPresetChips(ctx, presets, currentValue, onPick, disabled = false) {
  const { el } = ctx;
  const normalized = String(currentValue ?? '').trim();
  return el('div', { class: 'context-presets', attrs: { role: 'group', 'aria-label': '上下文容量快捷预设' } },
    presets.map(({ label, value }) => {
      const target = value == null ? '' : String(value);
      const active = normalized === target;
      return el('button', {
        class: `context-preset-chip${active ? ' is-active' : ''}`,
        type: 'button',
        disabled: disabled ? true : null,
        attrs: { 'aria-pressed': String(active) },
        on: { click: () => onPick(target) },
      }, [el('span', { text: label })]);
    }));
}

export function clientConfirm(ctx, title, description, action, fields = [], confirmText = '确认') {
  const { el } = ctx;
  const error = el('p', { class: 'hint', attrs: { role: 'status' } });
  const dialog = el('section', { class: 'modal', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': title } }, [
    el('header', { class: 'modal-head' }, [el('h2', { class: 'modal-title', text: title })]),
    el('div', { class: 'modal-body client-panel-body' }, [el('p', { class: 'hint', text: description }), ...fields, error]),
    el('footer', { class: 'modal-foot' }, [clientButton(ctx, '取消', () => ctx.closeModal()),
      clientButton(ctx, confirmText, async () => {
        try { await action(); ctx.closeModal(); }
        catch (err) { error.textContent = ctx.describeError(err); }
      }, { tone: 'btn-accent' })]),
  ]);
  ctx.openModal(dialog);
}
