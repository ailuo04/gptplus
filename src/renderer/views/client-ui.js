export const CLIENT_NAMES = { codex: 'Codex', antigravity: 'Antigravity', orca: 'Orca' };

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

export function clientPanel(ctx, title, body, { tone, trailing, description } = {}) {
  const { el } = ctx;
  return el('section', { class: `card client-panel${tone ? ` client-${tone}` : ''}` }, [
    el('header', { class: 'card-head' }, [tone ? el('span', { class: 'client-lamp' }) : null,
      el('h2', { class: 'card-title', text: title }), description ? el('span', { class: 'card-desc', text: description }) : null, trailing]),
    el('div', { class: 'card-body client-panel-body' }, body),
  ]);
}

export function clientOverview(ctx, { target, enabled, toggle, description, metrics, notice }) {
  const { el } = ctx;
  return clientPanel(ctx, '连接总览', [clientMetaGrid(ctx, metrics), notice], {
    tone: target,
    description,
    trailing: el('div', { class: 'client-channel-control' }, [
      el('span', { class: 'hint', text: '网关通道' }),
      clientSwitch(ctx, target, enabled, toggle),
    ]),
  });
}

function clientMetaGrid(ctx, items) {
  const { el } = ctx;
  return el('div', { class: 'client-meta-grid' }, items.map(({ label, value, mono, chip }) =>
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
