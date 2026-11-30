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
        text: '可在此独立绑定提供商、按客户端启停模型并指定专属默认模型，互不干扰其他客户端。',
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

export function clientWorkbenchPanel(ctx, { target, defaultModelSlug = '', onSaveDefaultModel } = {}) {
  const { el, icon, state } = ctx;
  const clientName = CLIENT_NAMES[target] || target;
  const providers = Array.isArray(state.providers) ? state.providers : [];
  const allModels = Array.isArray(state.models) ? state.models : [];
  const assignedProviders = providers.filter((p) => providerHasClient(p, target));
  const unassignedProviders = providers.filter((p) => !providerHasClient(p, target));
  const scopedEnabledModels = allModels.filter((m) => m.enabled && modelHasClient(m, target));
  const remoteScopedModels = allModels.filter((m) => m.remote && modelHasClient(m, target));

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

  const toggleProviderForClient = async (provider, attach) => {
    const current = normalizeClientList(provider.clients, true);
    const next = attach
      ? normalizeClientList([...current, target], false)
      : current.filter((id) => id !== target);
    const res = await ctx.api.setProviderClients({ providerId: provider.id, clients: next });
    applyPartitionResult(ctx, res, target === 'codex');
    ctx.toast(
      attach ? `已将「${provider.name}」接入 ${clientName}` : `已将「${provider.name}」移出 ${clientName}`,
      'ok',
    );
  };

  const toggleModelForClient = async (provider, model) => {
    const current = effectiveProviderModelClients(provider, model);
    const activeForTarget = model.enabled !== false && current.includes(target);
    const next = activeForTarget
      ? current.filter((id) => id !== target)
      : normalizeClientList([...current, target], false);
    const res = await ctx.api.setModelClients({
      providerId: provider.id,
      modelId: model.id,
      clients: next,
      ensureEnabled: !activeForTarget,
    });
    applyPartitionResult(ctx, res, target === 'codex');
  };

  const cards = assignedProviders.map((provider) => {
    const pClients = normalizeClientList(provider.clients, true);
    const isExclusive = pClients.length === 1 && pClients[0] === target;
    const pModels = Array.isArray(provider.models) ? provider.models : [];
    const activeCount = pModels.filter(
      (m) => m.enabled !== false && effectiveProviderModelClients(provider, m).includes(target),
    ).length;

    return el('article', {
      class: `wb-pcard client-${target}${provider.enabled === false ? ' is-off' : ''}`,
    }, [
      el('div', { class: 'wb-pcard-head' }, [
        el('span', { class: `dot ${provider.enabled === false ? 'dot-off' : activeCount ? 'dot-ok' : 'dot-warn'}` }),
        el('div', { class: 'wb-pcard-title-wrap' }, [
          el('div', { class: 'wb-pcard-title-row' }, [
            el('strong', { class: 'wb-pcard-name ellipsis', text: provider.name || '(未命名)' }),
            el('span', { class: 'chip', text: API_SHORT_LABELS[provider.api] || provider.api || 'OpenAI' }),
            el('span', {
              class: `wb-scope-badge${isExclusive ? ' is-exclusive' : ''}`,
              text: isExclusive ? `${clientName} 专属` : `共享 · ${pClients.map((c) => CLIENT_NAMES[c]).join(' / ')}`,
            }),
          ]),
          el('div', {
            class: 'wb-pcard-url mono ellipsis',
            title: provider.baseUrl || '',
            text: provider.baseUrl || '未填写 Base URL',
          }),
        ]),
        el('div', { class: 'wb-pcard-actions' }, [
          el('button', {
            class: 'btn btn-xs btn-ghost',
            type: 'button',
            title: `编辑提供商 ${provider.name}`,
            on: { click: () => ctx.openProviderForm(provider.id) },
          }, [icon('pencil', 12), el('span', { text: '编辑' })]),
          clientButton(ctx, '移出', () => toggleProviderForClient(provider, false), {
            size: 'btn-xs',
            title: `将「${provider.name}」从 ${clientName} 移除（不删除提供商本身）`,
          }),
        ]),
      ]),
      el('div', { class: 'wb-pcard-models' }, pModels.length
        ? pModels.map((m) => {
            const mClients = effectiveProviderModelClients(provider, m);
            const onForTarget = provider.enabled !== false && m.enabled !== false && mClients.includes(target);
            return el('button', {
              class: `wb-model-pill${onForTarget ? ' is-on' : ' is-off'}`,
              type: 'button',
              title: onForTarget
                ? `已对 ${clientName} 启用 · 点击从此客户端停用`
                : `未对 ${clientName} 启用 · 点击为此客户端开启`,
              attrs: {
                'aria-pressed': onForTarget ? 'true' : 'false',
                'aria-label': `${clientName} 模型 ${m.label || m.id}`,
              },
              on: { click: () => void toggleModelForClient(provider, m) },
            }, [
              el('span', { class: 'wb-model-pill-dot', attrs: { 'aria-hidden': 'true' } }),
              el('span', { class: 'wb-model-pill-text ellipsis', text: m.label || m.id }),
            ]);
          })
        : [el('span', { class: 'hint', text: '暂无模型，点击右上「编辑」拉取或添加模型' })]),
    ]);
  });

  const providerSection = cards.length
    ? el('div', { class: 'wb-provider-grid' }, cards)
    : el('div', { class: 'wb-empty' }, [
        el('div', { class: 'wb-empty-title', text: `${clientName} 还没有绑定专属提供商` }),
        el('div', {
          class: 'wb-empty-desc',
          text: unassignedProviders.length
            ? '可从下方已有提供商一键接入，或直接新建仅服务于当前客户端的专属提供商。'
            : '点击右上角「+ 新增专属提供商」，添加只归属于当前客户端的上游接口与模型。',
        }),
        el('div', { class: 'wb-empty-actions' }, [
          el('button', {
            class: 'btn btn-sm btn-primary',
            type: 'button',
            on: { click: () => ctx.openProviderForm(null, { defaultClients: [target] }) },
          }, [icon('plus', 13), el('span', { text: `新增 ${clientName} 专属提供商` })]),
        ]),
      ]);

  const remoteNote = remoteScopedModels.length
    ? el('div', { class: 'wb-remote-bar' }, [
        icon('plug', 13),
        el('span', { text: `另有 ${remoteScopedModels.length} 个对等同步远端模型已分配给 ${clientName}` }),
        el('button', {
          class: 'btn btn-xs btn-ghost right',
          type: 'button',
          on: { click: () => ctx.navigate('models') },
        }, [el('span', { text: '在模型页管理' })]),
      ])
    : null;

  const poolTray = unassignedProviders.length
    ? el('div', { class: 'wb-pool-tray' }, [
        el('span', { class: 'wb-pool-label', text: `接入其他已有提供商（${unassignedProviders.length}）` }),
        el('div', { class: 'wb-pool-chips' }, unassignedProviders.map((provider) =>
          clientButton(
            ctx,
            `${provider.name || provider.id} (${(provider.models || []).length})`,
            () => toggleProviderForClient(provider, true),
            {
              icon: 'plus',
              iconSize: 11,
              size: 'btn-xs',
              className: 'wb-pool-btn',
              title: `将「${provider.name}」接入 ${clientName}`,
            },
          ),
        )),
      ])
    : null;

  return clientPanel(
    ctx,
    '专属提供商与模型',
    [defaultBar, providerSection, remoteNote, poolTray].filter(Boolean),
    {
      tone: target,
      className: 'client-workbench-card',
      description: `${assignedProviders.length} 个提供商 · ${scopedEnabledModels.length} 个可用模型`,
      trailing: el('div', { class: 'wb-head-actions' }, [
        el('button', {
          class: 'btn btn-sm btn-ghost',
          type: 'button',
          on: { click: () => ctx.navigate('providers') },
        }, [el('span', { text: '全局提供商池' })]),
        el('button', {
          class: 'btn btn-sm btn-primary',
          type: 'button',
          on: { click: () => ctx.openProviderForm(null, { defaultClients: [target] }) },
        }, [icon('plus', 13), el('span', { text: '新增专属提供商' })]),
      ]),
    },
  );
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
