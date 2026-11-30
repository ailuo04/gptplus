// 三个客户端共用的模型管理表和拖动排序交互。
import { clientButton, clientModelOptions, modelHasClient } from './client-ui.js';

const filters = new Map();
const viewState = { busy: false };

const dragState = {
  row: null,
  rowsBox: null,
  rows: [],
  startIndex: -1,
  targetIndex: -1,
  startY: 0,
  rowHeight: 0,
  rowTops: [],
  grabOffsetY: 0,
  moveFrame: 0,
  lastY: 0,
  pointerId: null,
  finish: null,
  onBlur: null,
};

/** 只列出当前客户端已分配的模型（含停用和已隐藏的远端模型）。 */
export function renderModels(ctx, clientId, defaultModel = '', onSaveDefaultModel) {
  if (dragState.row) cancelModelDrag();
  const { el, icon } = ctx;
  const supportsAgyContext = clientId === 'antigravity' || clientId === 'orca';
  const models = (ctx.state.models || []).filter((model) => modelHasClient(model, clientId));
  const filter = filters.get(clientId) || { query: '', onlyEnabled: false };
  filters.set(clientId, filter);
  const rowsBox = el('div', { class: 'table' });
  const countLabel = el('span', { class: 'card-desc' });

  function refresh() {
    if (dragState.rowsBox === rowsBox) cancelModelDrag();
    const visible = models.filter((m) => {
      if (filter.onlyEnabled && !m.enabled) return false;
      if (!filter.query) return true;
      return (
        String(m.label || '').toLowerCase().includes(filter.query) ||
        String(m.slug || '').toLowerCase().includes(filter.query) ||
        String(m.modelId || '').toLowerCase().includes(filter.query) ||
        String(m.providerName || '').toLowerCase().includes(filter.query)
      );
    });
    countLabel.textContent = `显示 ${visible.length} / ${models.length} 个`;

    const head = el('div', { class: 'trow thead' }, [
      el('span', { text: '显示名' }),
      el('span', { text: '模型 ID', title: 'slug：本地网关使用的模型 ID' }),
      el('span', { text: '来源提供商' }),
      el('span', { text: '状态' }),
      el('span', { text: '推理' }),
      el('span', { text: '默认' }),
      el('span', { text: '操作' }),
    ]);

    const rows = visible.map((m, index) => {
      const isDefault = m.slug === defaultModel;
      const row = el('div', {
        class: 'trow tbody-row' + (m.enabled ? '' : ' is-off') + (isDefault ? ' is-default' : ''),
        data: { orderKey: m.orderKey || `${m.providerId}::${m.modelId}` },
      }, [
        el('div', { class: 'cell-label' }, [
          el('span', { class: 'cell-label-text', title: m.label || m.modelId, text: m.label || m.modelId }),
          m.isNew ? el('span', { class: 'chip chip-warn', text: '新增' }) : null,
        ]),
        el('div', { class: 'cell-slug' }, [
          el('span', { class: 'slug-text', title: m.slug, text: m.slug }),
          el('button', {
            class: 'btn btn-icon',
            type: 'button',
            title: '复制 slug',
            attrs: { 'aria-label': '复制 slug' },
            on: { click: () => ctx.copyText(m.slug, ' slug') },
          }, [icon('copy', 12)]),
        ]),
        el('div', { class: 'cell-provider', title: m.providerName, text: m.providerName }),
        el('div', {}, [modelSwitch(ctx, m)]),
        el('div', {}, [
          m.remote ? el('span', { class: 'chip chip-codex', text: '远端' }) : null,
          m.remote && !m.detected ? el('span', { class: 'chip chip-err', text: '未检测到' }) : null,
          m.remote && m.hidden ? el('span', { class: 'chip chip-warn', text: '本机已删除' }) : null,
          m.reasoning
            ? el('span', { class: 'chip chip-accent', text: '推理' })
            : !m.remote ? el('span', { class: 'faint', text: '—' }) : null,
        ]),
        el('div', {}, [
          isDefault
            ? el('span', { class: 'chip chip-accent', text: '当前默认' })
            : el('button', {
                class: 'btn btn-sm btn-accent',
                type: 'button',
                // 停用模型当默认会被后端静默换成别的 slug，界面提示与实际写入不符；
                // 这里直接不给按钮。
                disabled: viewState.busy || !m.enabled ? true : null,
                title: m.enabled ? '设为默认' : '该模型已停用，不能设为默认',
                on: { click: () => void setDefaultModel(ctx, clientId, m.slug) },
              }, [el('span', { text: '设为默认' })]),
        ]),
        el('div', { class: 'model-order-actions' }),
      ]);
      row.lastElementChild.append(
        ...[
          supportsAgyContext ? agyContextButton(ctx, m, clientId) : null,
          remoteLabelButton(ctx, m),
          deleteModelButton(ctx, m),
          dragHandle(ctx, row, filter.query || filter.onlyEnabled, visible, index),
        ].filter(Boolean),
      );
      return row;
    });

    if (!rows.length) {
      rowsBox.replaceChildren(
        el('div', { class: 'log-empty' }, [
          el('div', { text: models.length ? '没有匹配的模型' : '当前客户端还没有分配模型' }),
          el('div', { class: 'faint', text: models.length ? '清空搜索框或取消「只看已启用」' : '可在上方接入提供商或为当前客户端启用模型。' }),
        ]),
      );
      return;
    }
    rowsBox.replaceChildren(head, ...rows);
    if (!filter.query && !filter.onlyEnabled) {
      bindDragRows(ctx, rows);
    }
  }

  const searchInput = el('input', {
    class: 'input',
    type: 'search',
    value: filter.query,
    placeholder: '搜索模型显示名、slug 或提供商',
    attrs: { spellcheck: 'false', 'aria-label': '搜索模型' },
    on: {
      input: (e) => {
        filter.query = e.target.value.trim().toLowerCase();
        refresh();
      },
    },
  });

  const onlyCheck = el('input', {
    type: 'checkbox',
    checked: filter.onlyEnabled ? true : null,
    on: {
      change: (e) => {
        filter.onlyEnabled = e.target.checked;
        refresh();
      },
    },
  });

  refresh();

  return el('section', { class: `card client-panel client-models-card client-${clientId}` }, [
    el('header', { class: 'card-head' }, [
      icon('box', 14),
      el('h2', { class: 'card-title', text: '模型管理' }),
      countLabel,
      el('span', { class: 'right' }),
      el('label', { class: 'check' }, [onlyCheck, el('span', { text: '只看已启用' })]),
    ]),
    el('div', { class: 'card-body client-panel-body' }, [
      ...clientModelOptions(ctx, { target: clientId, defaultModelSlug: defaultModel, onSaveDefaultModel }),
      el('div', { class: 'toolbar model-filter-toolbar' }, [searchInput]),
      rowsBox,
      supportsAgyContext && models.length ? el('div', { class: 'hint', text: '点模型行的方框按钮设置上下文窗口，Antigravity 和 Orca 中的 agy 网关会话共用该设置。' }) : null,
      el('div', {
        class: 'hint',
        text: '拖动右侧把手调整顺序。状态开关和删除会影响该模型关联的所有客户端；仅调整当前客户端的分配，请使用上方提供商卡片或远端模型分配。',
      }),
    ]),
  ]);
}

function agyContextButton(ctx, model, client) {
  const { el, icon } = ctx;
  const modelKey = model.orderKey || `${model.providerId}::${model.modelId}`;
  const tokens = ctx.state.status?.antigravity?.modelContextWindows?.[modelKey];
  const title = '上下文窗口：' + (tokens == null ? '默认' : `${tokens.toLocaleString()} Token`);
  return el('button', {
    class: `btn btn-icon model-context${tokens == null ? '' : ' btn-accent'}`,
    type: 'button', title, attrs: { 'aria-label': `设置上下文窗口 ${model.label || model.modelId}` },
    on: { click: () => {
      const input = el('input', {
        class: 'input mono', type: 'number', value: tokens == null ? '' : String(tokens),
        attrs: { 'aria-label': '上下文窗口 Token', min: '100000', max: '10000000', step: '1', placeholder: '留空使用默认值' },
      });
      ctx.openModal(el('section', {
        class: 'modal', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': '设置上下文窗口' },
      }, [
        el('div', { class: 'modal-head' }, [el('div', { class: 'grow' }, [
          el('h2', { text: '设置上下文窗口' }),
          el('div', { class: 'modal-sub', text: `${model.providerName} · ${model.label || model.modelId}` }),
        ])]),
        el('div', { class: 'modal-body' }, [
          el('label', { class: 'client-field' }, [el('span', { text: '上下文窗口 Token' }), input]),
          el('p', { class: 'hint', text: '填入 100,000–10,000,000 的整数且不要超过上游支持的容量。留空用默认值；Antigravity 和 Orca 中新启动的 agy 网关会话共用此值。' }),
        ]),
        el('div', { class: 'modal-foot' }, [
          el('span', { class: 'right' }),
          clientButton(ctx, '取消', () => ctx.closeModal()),
          clientButton(ctx, '保存窗口', async () => {
            if (input.validity?.badInput) throw new Error('请输入整数 Token');
            const value = input.value.trim();
            const next = await ctx.api.setAgyContextWindow({ client, modelKey, windowTokens: value ? Number(value) : null });
            ctx.state.status = next;
            ctx.closeModal();
            ctx.renderCurrent?.(true, { preserveScrollTop: true });
            ctx.toast('上下文窗口已保存', 'ok');
          }, { tone: 'btn-accent', icon: 'check' }),
        ]),
      ]));
    } },
  }, [icon('box', 14)]);
}

function modelSwitch(ctx, model) {
  const { el } = ctx;
  const available = model.providerEnabled !== false && model.hidden !== true;
  const on = model.enabled && available;
  return el('button', {
    class: 'model-switch switch-table',
    type: 'button',
    role: 'switch',
    disabled: viewState.busy || !available ? true : null,
    title: available ? (on ? '全局停用模型' : '全局启用模型') : '请先启用提供商',
    attrs: { 'aria-checked': on ? 'true' : 'false', 'aria-label': (on ? '停用' : '启用') + ' ' + (model.label || model.modelId) },
    on: { click: () => void toggleModel(ctx, model, !on) },
  });
}

function dragHandle(ctx, row, filtered, models, index) {
  const { el } = ctx;
  return el('button', {
    class: 'btn btn-icon model-drag-handle',
    type: 'button',
    disabled: viewState.busy || filtered || models.length < 2 ? true : null,
    title: filtered ? '清空搜索并取消「只看已启用」后可排序' : '按住拖动调整模型顺序',
    attrs: { 'aria-label': `拖动第 ${index + 1} 个模型调整顺序`, 'tabindex': '-1' },
    on: {
      pointerdown: (event) => beginModelDrag(ctx, event, row),
    },
  }, [el('span', { class: 'drag-grip', text: '::' })]);
}

function deleteModelButton(ctx, model) {
  const { el, icon } = ctx;
  return el('button', {
    class: 'btn btn-icon ' + (model.remote && model.hidden ? 'btn-accent' : 'btn-danger') + ' model-delete',
    type: 'button',
    disabled: viewState.busy ? true : null,
    title: model.remote && model.hidden ? '恢复该远端模型' : '删除该模型（影响所有已分配客户端）',
    attrs: { 'aria-label': `删除模型 ${model.label || model.modelId}` },
    on: { click: () => confirmDeleteModel(ctx, model) },
  }, [icon(model.remote && model.hidden ? 'refresh' : 'trash', 13)]);
}

function remoteLabelButton(ctx, model) {
  if (!model.remote) return null;
  const { el, icon } = ctx;
  return el('button', { class: 'btn btn-icon', type: 'button', title: '修改远端模型显示名',
    attrs: { 'aria-label': '修改远端模型显示名' }, on: { click: () => void renameRemoteModel(ctx, model) } }, [icon('pencil', 12)]);
}

async function renameRemoteModel(ctx, model) {
  const next = window.prompt('远端模型显示名', model.label || model.modelId);
  if (!next || next.trim() === model.label) return;
  try {
    const status = await ctx.api.setRemoteModelLabel({ providerId: model.providerId, modelId: model.modelId, label: next.trim() });
    if (status && typeof status === 'object') ctx.state.status = status;
    ctx.toast('远端模型显示名已保存', 'ok');
    markRelaunchIfInjected(ctx);
    await ctx.reload('models', { preserveScrollTop: true });
  } catch (err) { ctx.toastError(err, '保存远端显示名失败'); }
}

/** 删除二次确认：说明会影响哪些地方，避免误删掉正在注入的模型。 */
function confirmDeleteModel(ctx, model) {
  const { el, icon, state } = ctx;
  const inject = state.inject || (state.status && state.status.inject) || {};
  const isCodexDefault = inject.defaultModel === model.slug;
  const otherDefault = ['antigravity', 'orca'].some((client) => state.status?.[client]?.defaultModel === model.slug);
  const restoring = model.remote && model.hidden;
  const sameProvider = (state.models || []).filter((item) => item.providerId === model.providerId);
  const emptiesProvider = sameProvider.length <= 1;
  const modelKeyOf = (item) => item.orderKey || `${item.providerId}::${item.modelId}`;
  const lastEnabled = model.enabled && modelHasClient(model, 'codex') && (state.models || []).every(
    (item) => !item.enabled || !modelHasClient(item, 'codex') || modelKeyOf(item) === modelKeyOf(model),
  );
  let confirmBtn = null;
  let busy = false;

  const details = [
    `「${model.label || model.modelId}」会从提供商「${model.providerName}」的模型列表中移除，所有已分配的客户端都将无法使用它。`,
    isCodexDefault ? '它当前是默认模型，删除后默认值会自动落到下一个启用的模型。' : '',
    otherDefault ? '它当前也是某个客户端的默认模型。' : '',
    lastEnabled && inject.enabled
      ? '这是最后一个启用模型：删除后没有模型可注入，ChatGPT 会还原成官方模型。'
      : '',
    '删除后如果想恢复，需要在「提供商管理」里重新添加这个模型 ID。',
  ].filter(Boolean);
  if (model.remote) {
    details.splice(0, details.length,
      '「' + (model.label || model.modelId) + '」的处理只影响本机，远端共享端不会被修改。',
      '隐藏记录会保留；以后可恢复显示。同步不会自动重新添加你在本机隐藏的模型。',
    );
  }

  const run = async () => {
    if (busy) return;
    busy = true;
    viewState.busy = true;
    confirmBtn.disabled = true;
    confirmBtn.classList.add('is-busy');
    confirmBtn.lastElementChild.textContent = '删除中…';
    try {
      const wasInjected = !!inject.enabled;
      const status = model.remote && model.hidden
        ? await ctx.api.restoreRemoteModel({ providerId: model.providerId, modelId: model.modelId })
        : model.remote
          ? await ctx.api.deleteRemoteModel({ providerId: model.providerId, modelId: model.modelId })
        : await ctx.api.deleteModel({ providerId: model.providerId, modelId: model.modelId });
      if (status && typeof status === 'object') {
        ctx.state.status = status;
        if (status.inject) ctx.state.inject = { ...(ctx.state.inject || {}), ...status.inject };
      }
      const injectionDropped = wasInjected && status && status.inject && !status.inject.enabled;
      ctx.closeModal();
      // 注入开启时，目录和 Codex 配置都刚被改写（或已被还原），都要重启客户端才生效。
      if (wasInjected) ctx.markRelaunchNeeded?.();
      const name = model.label || model.modelId;
      if (model.remote && model.hidden) {
        ctx.toast('已恢复远端模型「' + name + '」，仍保持停用', 'ok');
      } else if (model.remote) {
        ctx.toast('已在本机隐藏远端模型「' + name + '」', 'warn');
      } else if (injectionDropped) {
        ctx.toast(`已删除模型「${name}」，没有剩余启用模型，已还原 ChatGPT 官方模型`, 'warn');
      } else {
        ctx.toast(`已删除模型「${name}」`, 'ok');
      }
    } catch (err) {
      ctx.toastError(err, '删除模型失败');
    } finally {
      busy = false;
      viewState.busy = false;
      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.classList.remove('is-busy');
        confirmBtn.lastElementChild.textContent = '删除模型';
      }
      await ctx.reload('models', { preserveScrollTop: true });
    }
  };

  confirmBtn = el('button', {
    class: 'btn btn-danger',
    type: 'button',
    on: { click: () => void run() },
  }, [icon('trash', 13), el('span', { text: '删除模型' })]);

  const modal = el('section', {
    class: 'modal model-delete-modal',
    attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': '删除模型' },
  }, [
    el('div', { class: 'modal-head' }, [
      el('div', { class: 'grow' }, [
        el('h2', { text: '删除模型' }),
        el('div', { class: 'modal-sub', text: `${model.providerName || '提供商'} · ${model.modelId}` }),
      ]),
      el('button', {
        class: 'btn btn-icon',
        type: 'button',
        title: '关闭',
        attrs: { 'aria-label': '关闭' },
        on: { click: () => ctx.closeModal() },
      }, [icon('x', 15)]),
    ]),
    el('div', { class: 'modal-body' }, [
      el('div', { class: 'note note-warn' }, [
        icon('alert', 14),
        el('div', {
          class: 'grow',
          text: lastEnabled && inject.enabled ? '这是最后一个启用模型，删除后注入会自动关闭' : '删除后不可恢复',
        }),
      ]),
      el('div', { class: 'model-delete-reasons' }, details.map((text) => el('div', { class: 'hint', text }))),
    ]),
    el('div', { class: 'modal-foot' }, [
      el('span', { class: 'hint', text: emptiesProvider ? '该提供商的模型列表将被清空' : '其它模型和提供商设置不受影响' }),
      el('span', { class: 'right' }),
      el('button', { class: 'btn btn-ghost', type: 'button', on: { click: () => ctx.closeModal() } }, [
        el('span', { text: '取消' }),
      ]),
      confirmBtn,
    ]),
  ]);
  ctx.openModal(modal);
}

/** 计算拖动项插入目标位置后的完整顺序。 */
export function reorderModelKeys(keys, fromIndex, toIndex) {
  const next = Array.isArray(keys) ? keys.slice() : [];
  if (fromIndex < 0 || fromIndex >= next.length || toIndex < 0 || toIndex >= next.length) return next;
  const [item] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, item);
  return next;
}

function bindDragRows(ctx, rows) {
  rows.forEach((row) => {
    row.addEventListener('pointerdown', (event) => {
      if (event.target && event.target.closest && event.target.closest('button')) return;
      beginModelDrag(ctx, event, row);
    });
  });
}

function beginModelDrag(ctx, event, row) {
  if (event.button !== undefined && event.button !== 0) return;
  const rowsBox = row.parentNode;
  if (dragState.row) {
    // 上一次拖拽没有正常收尾时（页面重绘、窗口失焦、指针丢事件），状态会一直停在旧行上。
    // 旧行还属于当前这张表就说明拖拽真的在进行，否则必须清掉——否则之后每次按下都会
    // 在第一道检查处被静默忽略，表现为“怎么拖都不换位置且没有任何提示”。
    if (rowsBox && dragState.rowsBox === rowsBox && dragState.row.isConnected !== false) return;
    cancelModelDrag();
  }
  if (viewState.busy || !rowsBox) return;
  const rows = Array.from(rowsBox.children).filter((child) => child.classList.contains('tbody-row'));
  const startIndex = rows.indexOf(row);
  if (startIndex < 0 || rows.length < 2) return;
  const rect = row.getBoundingClientRect();
  dragState.row = row;
  dragState.rowsBox = rowsBox;
  dragState.rows = rows;
  dragState.startIndex = startIndex;
  dragState.targetIndex = startIndex;
  dragState.startY = event.clientY;
  dragState.lastY = event.clientY;
  dragState.rowHeight = rect.height || row.offsetHeight || 1;
  dragState.rowTops = rows.map((item) => item.getBoundingClientRect().top);
  dragState.grabOffsetY = event.clientY - rect.top;
  dragState.pointerId = event.pointerId ?? null;
  dragState.finish = (finishEvent) => finishModelDrag(ctx, rowsBox, finishEvent);
  dragState.onBlur = () => cancelModelDrag();
  row.classList.add('is-dragging');
  row.setPointerCapture?.(event.pointerId);
  rowsBox.classList.add('is-dragging-list');
  rowsBox.addEventListener('pointermove', onModelDragMove);
  rowsBox.addEventListener('pointerup', dragState.finish);
  rowsBox.addEventListener('pointercancel', dragState.finish);
  // 指针在表格外松开、或窗口在拖拽中失焦时，rowsBox 收不到 pointerup。
  // 窗口级监听保证拖拽一定能收尾，不会把状态永久卡住。
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pointermove', onModelDragMove, true);
    window.addEventListener('pointerup', dragState.finish, true);
    window.addEventListener('pointercancel', dragState.finish, true);
    window.addEventListener('blur', dragState.onBlur);
  }
  event.preventDefault?.();
}

/** 摘掉拖拽期间挂在列表和窗口上的监听。 */
function removeDragListeners() {
  const rowsBox = dragState.rowsBox;
  if (rowsBox) {
    rowsBox.removeEventListener('pointermove', onModelDragMove);
    rowsBox.removeEventListener('pointerup', dragState.finish);
    rowsBox.removeEventListener('pointercancel', dragState.finish);
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener?.('pointermove', onModelDragMove, true);
    window.removeEventListener?.('pointerup', dragState.finish, true);
    window.removeEventListener?.('pointercancel', dragState.finish, true);
    window.removeEventListener?.('blur', dragState.onBlur);
    if (dragState.moveFrame) window.cancelAnimationFrame?.(dragState.moveFrame);
  }
  dragState.moveFrame = 0;
}

/** 放弃当前拖拽：撤销位移、摘掉监听，不写入顺序。 */
function cancelModelDrag() {
  const rows = Array.isArray(dragState.rows) ? dragState.rows : [];
  removeDragListeners();
  if (dragState.rowsBox) dragState.rowsBox.classList.remove('is-dragging-list');
  rows.forEach((row) => {
    row.classList.remove('is-dragging');
    row.style.setProperty('transform', 'none');
  });
  resetDragState();
}

/** 只复位模块状态，不动 DOM：保存成功后由 finishModelDrag 复用。 */
function resetDragState() {
  dragState.row = null;
  dragState.rowsBox = null;
  dragState.rows = [];
  dragState.rowTops = [];
  dragState.startIndex = -1;
  dragState.targetIndex = -1;
  dragState.pointerId = null;
  dragState.finish = null;
  dragState.onBlur = null;
}

function onModelDragMove(event) {
  if (!dragState.row || dragState.pointerId !== null && event.pointerId !== dragState.pointerId) return;
  dragState.lastY = event.clientY;
  scheduleDragFrame();
  event.preventDefault?.();
}

function scheduleDragFrame(ctx) {
  if (!dragState.row || dragState.moveFrame) return;
  const raf = typeof window !== 'undefined' && window.requestAnimationFrame;
  if (typeof raf === 'function') {
    dragState.moveFrame = raf(() => {
      dragState.moveFrame = 0;
      updateDragVisual(ctx);
    });
  } else {
    updateDragVisual(ctx);
  }
}

function updateDragVisual(ctx) {
  if (!dragState.row) return;
  const rows = dragState.rows;
  const draggedY = dragState.lastY - dragState.startY;
  const targetIndex = dragTargetIndex(
    dragState.rowTops,
    dragState.startIndex,
    dragState.rowHeight,
    dragState.lastY,
    dragState.grabOffsetY,
  );
  // 让位与提交共用同一个 targetIndex，并且按整格位移：预览里看到的顺序就是
  // 松手后写入的顺序，不会再出现“看着已经换位、松手却弹回原位”。
  const rowOffsets = dragRowOffsets(
    dragState.rowTops,
    dragState.startIndex,
    targetIndex,
    dragState.rowHeight,
  );
  dragState.targetIndex = targetIndex;
  rows.forEach((row, index) => {
    if (index === dragState.startIndex) {
      row.style.setProperty('transform', `translateY(${draggedY}px)`);
      return;
    }
    const offset = rowOffsets[index] || 0;
    row.style.setProperty('transform', offset ? `translateY(${offset}px)` : 'none');
  });
}

/** 预览位移：被拖行已经越过的格子整格让位，保证预览顺序 == 提交顺序。 */
export function dragRowOffsets(rowTops, startIndex, targetIndex, rowHeight) {
  if (!Array.isArray(rowTops) || !rowTops.length || rowHeight <= 0) return [];
  if (startIndex < 0 || startIndex >= rowTops.length) return rowTops.map(() => 0);

  const offsets = rowTops.map(() => 0);
  if (targetIndex > startIndex) {
    for (let index = startIndex + 1; index <= targetIndex && index < rowTops.length; index += 1) {
      offsets[index] = -rowHeight;
    }
  } else if (targetIndex >= 0 && targetIndex < startIndex) {
    for (let index = targetIndex; index < startIndex; index += 1) {
      offsets[index] = rowHeight;
    }
  }
  return offsets;
}

/** 被拖行中心越过相邻格边界时换位（拖半行就换一格），正反方向使用同一条边界。 */
export function dragTargetIndex(rowTops, startIndex, rowHeight, pointerY, grabOffsetY) {
  if (!Array.isArray(rowTops) || !rowTops.length || rowHeight <= 0) return startIndex;
  if (startIndex < 0 || startIndex >= rowTops.length) return startIndex;

  const draggedCenter = pointerY - grabOffsetY + rowHeight / 2;
  let naturalIndex = startIndex;
  if (draggedCenter > rowTops[startIndex]) {
    // 向下：中心越过下一格的上边界，就算进入下一格
    for (let index = startIndex + 1; index < rowTops.length; index += 1) {
      if (draggedCenter <= rowTops[index]) break;
      naturalIndex = index;
    }
  } else if (draggedCenter < rowTops[startIndex]) {
    // 向上：中心越过上一格的下边界，就算进入上一格
    for (let index = startIndex - 1; index >= 0; index -= 1) {
      if (draggedCenter >= rowTops[index] + rowHeight) break;
      naturalIndex = index;
    }
  }

  return naturalIndex;
}

async function finishModelDrag(ctx, rowsBox, event) {
  if (!dragState.row || dragState.pointerId !== null && event?.pointerId !== dragState.pointerId) return;
  if (Number.isFinite(event?.clientY)) {
    // 松手可能发生在最后一个 requestAnimationFrame 之前，先同步目标位置再提交。
    dragState.lastY = event.clientY;
    updateDragVisual(ctx);
  }
  const rows = dragState.rows;
  const fromIndex = dragState.startIndex;
  const toIndex = dragState.targetIndex;
  const draggedRow = dragState.row;
  const orderKeys = rows.map((row) => row.dataset.orderKey).filter(Boolean);
  const visibleOrder = reorderModelKeys(orderKeys, fromIndex, toIndex);
  // 仅重排本表涉及的槽位，不把其他客户端独有的模型挤到清单末尾。
  const visibleKeys = new Set(orderKeys);
  let nextIndex = 0;
  const nextKeys = (ctx.state.models || []).map((model) => {
    const key = model.orderKey || `${model.providerId}::${model.modelId}`;
    return visibleKeys.has(key) ? visibleOrder[nextIndex++] : key;
  });
  const firstRects = new Map(rows.map((row) => [row, row.getBoundingClientRect()]));
  const movedRows = reorderModelRows(rowsBox, rows, fromIndex, toIndex);
  removeDragListeners();
  resetDragState();
  if (fromIndex === toIndex || !nextKeys.length) {
    rowsBox.classList.remove('is-dragging-list');
    rows.forEach((row) => {
      row.classList.remove('is-dragging');
      row.style.setProperty('transform', 'none');
    });
    return;
  }
  animateRowsToFinalPosition(rowsBox, firstRects, movedRows);
  viewState.busy = true;
  let saved = false;
  try {
    const status = await ctx.api.reorderModels({ orderKeys: nextKeys });
    applyModelOrderToState(ctx, nextKeys);
    if (status && typeof status === 'object') ctx.state.status = status;
    markRelaunchIfInjected(ctx);
    saved = true;
  } catch (err) {
    ctx.toastError(err, '调整模型顺序失败');
  } finally {
    viewState.busy = false;
    if (!saved) await ctx.reload('models', { preserveScrollTop: true });
  }
  void draggedRow;
}

/** 保存成功后只同步内存顺序，避免重建整页导致松手瞬间闪烁。 */
function applyModelOrderToState(ctx, orderKeys) {
  const models = Array.isArray(ctx.state.models) ? ctx.state.models : [];
  const byKey = new Map(models.map((model) => [
    model.orderKey || `${model.providerId}::${model.modelId}`,
    model,
  ]));
  const ordered = [];
  for (const key of orderKeys) {
    const model = byKey.get(key);
    if (!model) continue;
    ordered.push(model);
    byKey.delete(key);
  }
  ctx.state.models = [...ordered, ...byKey.values()];
}

function reorderModelRows(rowsBox, currentRows, fromIndex, toIndex) {
  const rows = currentRows.slice();
  const [moved] = rows.splice(fromIndex, 1);
  rows.splice(toIndex, 0, moved);
  // 直接按最终顺序追加已有节点，保留表头，同时避免 insertBefore 链在不同 DOM 实现中失去顺序。
  rowsBox.append(...rows);
  return rows;
}

function animateRowsToFinalPosition(rowsBox, firstRects, movedRows) {
  rowsBox.classList.add('is-dragging-list');
  movedRows.forEach((row) => {
    row.classList.remove('is-dragging');
    // 先关掉过渡再归零：拖拽期间非拖动行带让位过渡，否则这里量到的 lastRects 会落在动画中途。
    row.style.setProperty('transition', 'none');
    row.style.setProperty('transform', 'none');
  });
  const lastRects = new Map(movedRows.map((row) => [row, row.getBoundingClientRect()]));
  movedRows.forEach((row) => {
    const first = firstRects.get(row);
    const last = lastRects.get(row);
    if (!first || !last) return;
    const dx = first.left - last.left;
    const dy = first.top - last.top;
    if (!dx && !dy) return;
    row.style.setProperty('transition', 'none');
    row.style.setProperty('transform', `translate(${dx}px, ${dy}px)`);
  });
  const raf = typeof window !== 'undefined' && window.requestAnimationFrame;
  const play = () => {
    movedRows.forEach((row) => {
      row.style.setProperty('transition', 'transform var(--dur-2) var(--ease-out)');
      row.style.setProperty('transform', 'none');
    });
    window.setTimeout(() => {
      rowsBox.classList.remove('is-dragging-list');
      movedRows.forEach((row) => row.style.removeProperty('transition'));
    }, 200);
  };
  if (typeof raf === 'function') raf(play);
  else play();
}

// ============ 动作 ============
async function toggleModel(ctx, model, enabled) {
  if (viewState.busy || !model.orderKey) return;
  viewState.busy = true;
  try {
    const status = model.remote
      ? await ctx.api.setRemoteModelEnabled({ providerId: model.providerId, modelId: model.modelId, enabled })
      : await ctx.api.setModelEnabled({ providerId: model.providerId, modelId: model.modelId, enabled });
    ctx.state.status = status;
    markRelaunchIfInjected(ctx);
    ctx.toast((enabled ? '已启用' : '已停用') + '模型「' + (model.label || model.modelId) + '」', 'ok');
  } catch (err) {
    ctx.toastError(err, '修改模型状态失败');
  } finally {
    viewState.busy = false;
    await ctx.reload('models');
  }
}

async function setDefaultModel(ctx, clientId, slug) {
  if (!slug || viewState.busy) return;
  viewState.busy = true;
  try {
    const status = await ctx.api.setClientDefaultModel({ client: clientId, model: slug });
    if (status && typeof status === 'object') {
      ctx.state.status = status;
      if (status.inject) ctx.state.inject = { ...(ctx.state.inject || {}), ...status.inject };
    }
    const applied = clientId === 'codex' ? status?.inject?.defaultModel : status?.[clientId]?.defaultModel;
    if (applied === slug) {
      if (clientId === 'codex') markRelaunchIfInjected(ctx);
      const model = (ctx.state.models || []).find((m) => m.slug === slug);
      ctx.toast(`默认模型已设为「${model?.label || slug}」`, 'ok');
    } else {
      ctx.toast('默认模型未更改，请刷新后重试', 'warn');
    }
  } catch (err) {
    ctx.toastError(err, '设置默认模型失败');
  } finally {
    viewState.busy = false;
    await ctx.reload('models', { preserveScrollTop: true });
  }
}

/** 模型状态、排序或默认值变化会影响已写入的客户端目录。 */
function markRelaunchIfInjected(ctx) {
  const inject = ctx.state.inject || ctx.state.status?.inject;
  if (inject?.enabled) ctx.markRelaunchNeeded?.();
}
