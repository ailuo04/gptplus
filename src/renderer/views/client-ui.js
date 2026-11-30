export const CLIENT_NAMES = { codex: 'Codex', antigravity: 'Antigravity', orca: 'Orca' };
export const CLIENT_ORDER = ['codex', 'antigravity', 'orca'];

const API_SHORT_LABELS = { openai: 'OpenAI', responses: 'Responses', anthropic: 'Anthropic' };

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

export function providerHasClient(provider, clientId) {
  return normalizeClientList(provider?.clients, true).includes(clientId);
}

export function modelHasClient(model, clientId) {
  if (!model) return false;
  if (Array.isArray(model.assignedClients)) return model.assignedClients.includes(clientId);
  if (Array.isArray(model.modelClients)) return model.modelClients.includes(clientId);
  if (Array.isArray(model.providerClients)) return model.providerClients.includes(clientId);
  return true;
}

function effectiveProviderModelClients(provider, model) {
  const providerClients = normalizeClientList(provider?.clients, true);
  if (!Array.isArray(model?.clients)) return providerClients;
  const scoped = normalizeClientList(model.clients, false);
  return scoped.filter((id) => providerClients.includes(id));
}

function applyPartitionResult(ctx, res, touchesCodex = false) {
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

export function clientOverview(ctx, { target, enabled, toggle, description, metrics, notice }) {
  const { el } = ctx;
  const banner = el('div', { class: 'client-overview-banner' }, [
    el('img', {
      class: 'client-overview-logo',
      attrs: { src: `./assets/clients/${target}.png`, alt: '', width: '36', height: '36' },
    }),
    el('div', { class: 'client-overview-copy' }, [
      el('div', { class: 'client-overview-title-row' }, [
        el('strong', { class: 'client-overview-name', text: `${CLIENT_NAMES[target]} 专属工作台` }),
        el('span', {
          class: `chip ${enabled ? `chip-client-on client-${target}` : ''}`,
          text: enabled ? '通道已接通' : '通道未开启',
        }),
      ]),
      el('div', {
        class: 'client-overview-sub',
        text: '可在此绑定提供商、选择当前客户端使用的模型，并设置专属默认模型。',
      }),
    ]),
  ]);
  return clientPanel(ctx, '连接总览', [banner, clientMetaGrid(ctx, metrics), notice], {
    tone: target,
    className: 'client-overview-card',
    description,
    trailing: el('div', { class: 'client-channel-control' }, [
      el('span', { class: 'hint', text: '网关通道' }),
      clientSwitch(ctx, target, enabled, toggle),
    ]),
  });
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

export function clientModelOptions(ctx, { target, defaultModelSlug = '', onSaveDefaultModel } = {}) {
  const { el, icon, state } = ctx;
  const clientName = CLIENT_NAMES[target] || target;
  const allModels = Array.isArray(state.models) ? state.models : [];
  const scopedEnabledModels = allModels.filter((m) => m.enabled && modelHasClient(m, target));

  const defaultSelect = el('select', {
    class: 'input wb-default-select',
    value: defaultModelSlug || '',
    attrs: { 'aria-label': `${clientName} 专属默认模型` },
  }, [
    el('option', { value: '', text: '自动使用首个可用模型' }),
    ...scopedEnabledModels.map((model) => el('option', {
      value: model.slug,
      text: `${model.label || model.slug} · ${model.providerName}`,
    })),
  ]);

  const saveDefault = async () => {
    const chosen = defaultSelect.value || null;
    if (onSaveDefaultModel) {
      await onSaveDefaultModel(chosen);
      return;
    }
    const next = await ctx.api.setClientDefaultModel({ client: target, model: chosen });
    if (next && typeof next === 'object') {
      ctx.state.status = next;
      if (Array.isArray(next.models)) ctx.state.models = next.models;
    }
    ctx.toast(`已保存 ${clientName} 默认模型`, 'ok');
    ctx.renderChrome?.();
    ctx.renderCurrent?.(true, { preserveScrollTop: true });
  };

  const defaultBar = el('div', { class: 'wb-default-bar' }, [
    el('div', { class: 'wb-default-copy' }, [
      el('div', { class: 'wb-default-title' }, [
        icon('zap', 13),
        el('strong', { text: `${clientName} 默认首选模型` }),
        defaultModelSlug
          ? el('span', { class: 'chip chip-mono', text: defaultModelSlug })
          : el('span', { class: 'chip', text: '自动顺位' }),
      ]),
      el('div', {
        class: 'wb-default-desc',
        text: target === 'codex'
          ? '写入 Codex 配置的默认模型，仅从分配给 Codex 的启用模型中选择。'
          : `请求 /${target}/v1/models 时置顶返回并标记为默认，不影响其他客户端的默认模型。`,
      }),
    ]),
    el('div', { class: 'wb-default-ctl' }, [
      defaultSelect,
      clientButton(ctx, '保存默认', saveDefault, {
        icon: 'check',
        tone: 'btn-accent',
        disabled: !scopedEnabledModels.length && !defaultModelSlug,
      }),
    ]),
  ]);

  const remoteModels = allModels.filter((model) => model.remote && !model.hidden);
  const remotePool = remoteModels.length ? el('details', { class: 'client-preview' }, [
    el('summary', { text: '分配远端模型' }),
    el('div', { class: 'client-list' }, remoteModels.map((model) => {
      const assigned = modelHasClient(model, target);
      const label = model.label || model.modelId;
      const action = assigned ? '移出' : '接入';
      const button = clientButton(ctx, action, async () => {
        const clients = CLIENT_ORDER.filter((id) => id === target ? !assigned : modelHasClient(model, id));
        const res = await ctx.api.setModelClients({
          providerId: model.providerId, modelId: model.modelId, clients, ensureEnabled: !assigned,
        });
        applyPartitionResult(ctx, res, target === 'codex');
      }, { size: 'btn-xs' });
      button.setAttribute('aria-label', action + label);
      return el('div', { class: 'client-data-row' }, [
        el('span', { class: 'ellipsis', text: label }),
        el('span', { class: 'hint ellipsis', text: model.providerName || '' }),
        button,
      ]);
    })),
  ]) : null;

  return [defaultBar, remotePool];
}

const openModelAssignments = new Set();

export function providerModelAssignments(ctx, provider, target) {
  const { el } = ctx;
  const models = provider.models || [];
  if (!models.length) return el('div', { class: 'hint', text: '还没有模型：编辑提供商后可手动添加或从 /models 拉取' });
  const clientName = CLIENT_NAMES[target];
  const key = `${target}:${provider.id}`;
  const details = el('details', {
    class: 'client-preview provider-model-assignments',
    attrs: { open: openModelAssignments.has(key) ? '' : null },
    on: { toggle: (event) => {
      if (event.currentTarget.open) openModelAssignments.add(key);
      else openModelAssignments.delete(key);
    } },
  }, [
    el('summary', { text: `分配模型（${models.length}）` }),
    el('div', { class: 'model-mini' }, models.map((model) => {
      const current = effectiveProviderModelClients(provider, model);
      const enabled = provider.enabled !== false && model.enabled !== false && current.includes(target);
      const label = model.label || model.id;
      const button = el('button', {
        class: `wb-model-pill${enabled ? ' is-on' : ' is-off'}`,
        type: 'button',
        title: enabled ? `从 ${clientName} 移出` : `为 ${clientName} 启用`,
        attrs: { 'aria-pressed': String(enabled), 'aria-label': `${clientName} 模型 ${label}` },
        on: { click: async () => {
          if (button.disabled) return;
          button.disabled = true;
          try {
            const clients = enabled ? current.filter((id) => id !== target) : normalizeClientList([...current, target], false);
            const res = await ctx.api.setModelClients({
              providerId: provider.id, modelId: model.id, clients, ensureEnabled: !enabled,
            });
            applyPartitionResult(ctx, res, target === 'codex');
          } catch (error) {
            ctx.toastError(error, '更新模型分配失败');
          } finally {
            button.disabled = false;
          }
        } },
      }, [el('span', { class: 'wb-model-pill-dot', attrs: { 'aria-hidden': 'true' } }),
        el('span', { class: 'wb-model-pill-text ellipsis', text: label })]);
      return button;
    })),
  ]);
  return details;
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

export function backupPicker(ctx, doc, restore) {
  const { el } = ctx;
  if (!doc.backups?.length) return el('span', { class: 'hint', text: '暂无快照' });
  const select = el('select', { class: 'input', attrs: { 'aria-label': '选择配置快照' } },
    doc.backups.map((backup) => el('option', { value: backup.id, text: new Date(backup.at).toLocaleString() })));
  return el('div', { class: 'client-toolbar' }, [select, clientButton(ctx, '恢复快照', () => {
    const id = select.value;
    clientConfirm(ctx, '恢复配置快照', '恢复前会保留当前文件的快照。该操作会还原整个文件。', () => restore(id), [], '确认恢复');
  }, { icon: 'refresh' })]);
}
