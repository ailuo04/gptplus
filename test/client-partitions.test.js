'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('external JSON: validation precedes snapshot, stale edits fail, rollback and retention work', (t) => {
  const { createConfigFiles } = require('../src/core/client-config-files.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gptplus-clients-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'settings.json');
  const settings = createConfigFiles(path.join(root, 'backups')).file('antigravity', file, 'json');
  const initial = settings.read();
  assert.throws(() => settings.save('{', initial.revision), /JSON/);
  assert.deepEqual(settings.list(), []);
  settings.save('{"theme":"dark"}', initial.revision);
  const first = settings.read();
  settings.save('{"theme":"light"}', first.revision);
  assert.throws(() => settings.save('{}', first.revision), /已更改/);
  settings.restore(settings.list()[0].id, settings.read().revision);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { theme: 'dark' });
  for (let i = 0; i < 12; i++) settings.save(JSON.stringify({ i }), settings.read().revision);
  assert.equal(settings.list().length, 10);
  assert.throws(() => settings.restore('../outside', settings.read().revision), /备份/);
});

test('TOML validates malformed and duplicate keys and parses MCP tables', () => {
  const { validateConfig } = require('../src/core/client-config-files.js');
  assert.throws(() => validateConfig('toml', 'model = "bad'), /TOML/);
  assert.throws(() => validateConfig('toml', 'model="a"\nmodel="b"'), /TOML/);
  assert.equal(validateConfig('toml', '[mcp_servers.example]\ncommand="node"').mcp_servers.example.command, 'node');
});

test('AGY status reports the preferred config directory even when the CLI is not installed', async (t) => {
  const { createAntigravityCli } = require('../src/core/antigravity-cli.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gptplus-agy-status-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const status = await createAntigravityCli({ clientHome: home, resolve: () => null }).status();
  assert.equal(status.installed, false);
  assert.equal(status.configDir, path.join(home, '.gemini', 'antigravity-cli'));
  assert.equal(fs.existsSync(status.configDir), false, 'status must not create the directory');
});

test('AGY open folder prefers its config directory, falls back to .gemini, and creates the preferred directory when both are absent', async (t) => {
  const { registerIpc } = require('../src/core/ipc.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gptplus-agy-folder-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const gemini = path.join(home, '.gemini');
  const preferred = path.join(gemini, 'antigravity-cli');
  const handlers = new Map();
  const opened = [];
  let error = '';
  registerIpc({ ipcMain: { handle: (key, fn) => handlers.set(key, fn) },
    ctx: { clientHome: home, onLogEvent() {} },
    shell: { openPath: async (dir) => { opened.push(dir); assert.equal(fs.statSync(dir).isDirectory(), true); return error; } } });
  const open = handlers.get('gptplus:client:agy-open-folder');
  fs.mkdirSync(gemini);
  assert.deepEqual(await open(), { ok: true, path: gemini });
  assert.equal(fs.existsSync(preferred), false);
  fs.rmdirSync(gemini);
  assert.deepEqual(await open(), { ok: true, path: preferred });
  error = 'Unable to open';
  assert.deepEqual(await open(), { ok: false, path: preferred, error });
  assert.deepEqual(opened, [gemini, preferred, preferred]);
});

test('AGY gateway environment is child-only and Orca uses its own route', () => {
  const { gatewayEnvironment } = require('../src/core/antigravity-cli.js');
  const gateway = { getState: () => ({ running: true, url: 'http://127.0.0.1:18120' }), authHeaders: () => ({ Authorization: 'Bearer local-key' }) };
  const env = { AGY_LLM_GATEWAY_API_KEY: 'old', NO_PROXY: 'localhost' };
  assert.equal(gatewayEnvironment(gateway, env).AGY_LLM_GATEWAY_URL, 'http://127.0.0.1:18120/antigravity');
  const child = gatewayEnvironment(gateway, env, 'orca');
  assert.equal(child.AGY_LLM_GATEWAY_URL, 'http://127.0.0.1:18120/orca');
  assert.equal(child.AGY_LLM_GATEWAY_API_KEY, 'local-key');
  assert.equal(env.AGY_LLM_GATEWAY_API_KEY, 'old');
});

test('Orca gateway launch passes the catalog opt-in only to its launched process', async () => {
  const { createOrcaController } = require('../src/core/orca-controller.js');
  const gateway = { getState: () => ({ running: true, url: 'http://127.0.0.1:18120' }), authHeaders: () => ({ Authorization: 'Bearer local-key' }) };
  const calls = [];
  let running = false;
  const ctl = createOrcaController({ gateway, resolve: () => 'orca.exe', env: { AGY_LLM_GATEWAY_HEADERS: 'X-Old: 1' },
    run: async (_exe, args, options) => {
      calls.push({ args, env: options.env });
      if (args[0] === 'open') running = true;
      return { stdout: JSON.stringify({ ok: true, result: { app: { running, pid: running ? 41 : null } } }) };
    } });
  await ctl.restart();
  assert.deepEqual(calls.map(({ args }) => args), [['status', '--json'], ['open', '--json'], ['status', '--json']]);
  assert.equal(calls[1].env.AGY_LLM_GATEWAY_URL, 'http://127.0.0.1:18120/orca');
  assert.equal(calls[1].env.AGY_LLM_GATEWAY_HEADERS, 'X-Gptplus-Agy-Catalog: 1');
  assert.equal(calls[0].env.AGY_LLM_GATEWAY_HEADERS, undefined);
  assert.equal(calls[2].env.AGY_LLM_GATEWAY_HEADERS, undefined);
});

test('Orca status runs hidden with JSON and cannot route to inherited remote hosts', async () => {
  const { createOrcaController } = require('../src/core/orca-controller.js');
  const calls = [];
  const ctl = createOrcaController({ env: { ORCA_ENVIRONMENT: 'remote' }, resolve: () => 'orca.exe', run: async (exe, args, options) => {
    calls.push({ args, options });
    return { stdout: JSON.stringify({ ok: true, result: { app: { running: false } } }) };
  } });
  assert.equal((await ctl.status()).running, false);
  assert.deepEqual(calls[0].args, ['status', '--json']);
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal(calls[0].options.env.ORCA_ENVIRONMENT, undefined);
  assert.equal(calls.length, 1);
});

test('the sidebar groups all client views under a single entry', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
  const nav = html.match(/<nav\b[^>]*>[\s\S]*?<\/nav>/)[0];
  assert.equal([...nav.matchAll(/data-view="clients"/g)].length, 1);
  assert.doesNotMatch(nav, /data-view="(?:models|codex|antigravity|orca)"/);
  const routes = [...nav.matchAll(/data-view="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(routes, ['home', 'providers', 'clients', 'usage', 'plugins']);
});

test('client paths enforce independent switches, authentication and enabled models; final logs preserve client labels', async (t) => {
  const { createGateway } = require('../src/core/gateway/server.js');
  const config = { gateway: { token: 'test-local' }, antigravity: { enabled: true }, orca: { enabled: false }, providers: [{
    id: 'provider', name: 'Demo', api: 'openai', apiKey: 'upstream', baseUrl: 'https://upstream.invalid/v1',
    models: [{ id: 'works' }, { id: 'disabled', enabled: false }],
  }] };
  const logs = [];
  const gateway = createGateway({ store: { get: () => config }, log: (row) => logs.push(row),
    fetch: async () => Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }) });
  t.after(() => gateway.stop());
  const { url: modelBase } = await gateway.start({ port: 0 });
  const url = new URL(modelBase).origin;
  const headers = { Authorization: 'Bearer test-local', 'Content-Type': 'application/json' };
  assert.equal((await fetch(`${url}/antigravity/v1/models`)).status, 401);
  assert.equal((await fetch(`${url}/orca/v1/models`, { headers })).status, 403);
  const models = await (await fetch(`${url}/antigravity/v1/models`, { headers })).json();
  assert.equal(models.data.length, 1);
  const post = (prefix, model) => fetch(`${url}/${prefix}v1/chat/completions`, { method: 'POST', headers,
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ping' }], stream: false }) });
  assert.equal((await post('antigravity/', 'provider__disabled')).status, 404);
  assert.equal((await post('antigravity/', models.data[0].id)).status, 200);
  config.antigravity.enabled = false;
  config.orca.enabled = true;
  assert.equal((await post('antigravity/', models.data[0].id)).status, 403);
  assert.equal((await post('orca/', models.data[0].id)).status, 200);
  assert.equal((await post('', models.data[0].id)).status, 200);
  assert.deepEqual(logs.filter((row) => row.final && row.status === 200).map((row) => row.client), ['antigravity', 'orca', 'unknown']);
});

test('daily per-client totals survive clearing details and restarting', (t) => {
  const { createUsageStore } = require('../src/core/usage-store.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gptplus-client-usage-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const usagePath = path.join(root, 'usage.jsonl');
  const store = createUsageStore({ usagePath });
  for (const [client, total] of [['orca', 7], ['antigravity', 5], [undefined, 3]]) {
    store.append({ requestId: String(client), at: Date.now(), status: 200, final: true, client, tokens: { total_tokens: total } });
  }
  store.clear({ preserveTrend: true });
  const reopened = createUsageStore({ usagePath });
  assert.deepEqual(reopened.load(), []);
  const [day] = reopened.trend();
  assert.equal(day.tokens, 15);
  assert.deepEqual(day.clients, { orca: { tokens: 7, requests: 1 }, antigravity: { tokens: 5, requests: 1 } });
});

test('snapshots cannot restore or save across equal-content workspace files', (t) => {
  const { createConfigFiles } = require('../src/core/client-config-files.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gptplus-client-revision-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { file } = createConfigFiles(path.join(root, 'backups'));
  const first = file('antigravity', path.join(root, 'first', 'hooks.json'), 'json');
  const second = file('antigravity', path.join(root, 'second', 'hooks.json'), 'json');
  assert.throws(() => second.save('{}', first.read().revision), /已更改/);
  const saved = first.save('{}', first.read().revision);
  const [original] = first.list();
  assert.equal(first.restore(original.id, saved.revision).exists, false);
  assert.equal(first.list().length, 2);
});

test('per-client model order drives HTTP catalogs without rewriting Codex for Antigravity or Orca', (t) => {
  const { spawnSync } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gptplus-client-order-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = spawnSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const { createContext } = require('./src/core/context.js');
    const { registerIpc } = require('./src/core/ipc.js');
    (async () => {
      const ctx = await createContext();
      try {
        const key = (id) => 'p_demo::' + id;
        const ids = (models) => models.map((m) => m.modelId);
        ctx.store.upsertProvider({ id: 'p_demo', name: 'Demo', models: ['a', 'b', 'c'] });
        ctx.store.update((cfg) => {
          cfg.inject.enabled = true;
          cfg.antigravity.enabled = true;
          cfg.orca.enabled = true;
        });
        ctx.syncInjection();
        const handlers = new Map();
        registerIpc({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, ctx });
        const reorder = (client, ...order) => handlers.get('gptplus:model:reorder')({}, { client, orderKeys: order.map(key) });
        const move = (client, modelId, direction) => handlers.get('gptplus:model:move')({}, { client, providerId: 'p_demo', modelId, direction });
        const { CATALOG_PATH, CODEX_CONFIG_PATH } = ctx.paths;
        const files = [CATALOG_PATH, CODEX_CONFIG_PATH];
        for (const file of files) fs.utimesSync(file, 1234567890, 1234567890);
        const before = files.map((file) => [fs.statSync(file).mtimeMs, fs.readFileSync(file, 'utf8')]);
        const lastWrite = ctx.status().codex.lastWrite;

        await reorder('orca', 'c', 'a', 'b');
        await reorder('antigravity', 'b', 'a', 'c');
        await move('antigravity', 'c', 'up');
        await move('orca', 'c', 'up'); // No-op must not trigger a Codex write either.
        assert.deepEqual(ids(ctx.models()), ['a', 'b', 'c']);
        assert.deepEqual(ids(ctx.models('orca')), ['c', 'a', 'b']);
        assert.deepEqual(ids(ctx.models('antigravity')), ['b', 'c', 'a']);
        assert.deepEqual(ctx.status().codex.lastWrite, lastWrite);
        assert.deepEqual(files.map((file) => [fs.statSync(file).mtimeMs, fs.readFileSync(file, 'utf8')]), before);
        await assert.rejects(reorder('wrong', 'c'), /未知客户端/);
        await assert.rejects(move('wrong', 'c', 'up'), /未知客户端/);

        const status = await reorder('codex', 'a', 'c', 'b');
        assert.deepEqual(status.modelOrders, {
          codex: ['a', 'c', 'b'].map(key), antigravity: ['b', 'c', 'a'].map(key), orca: ['c', 'a', 'b'].map(key),
        });
        assert.deepEqual(ctx.store.get().modelOrder, status.modelOrders.codex);
        assert.deepEqual(JSON.parse(fs.readFileSync(CATALOG_PATH)).models.map((m) => m.slug), ['Demo__a', 'Demo__c', 'Demo__b']);

        const { url } = await ctx.gateway.start({ port: 0 });
        const headers = ctx.gateway.authHeaders();
        const list = async (prefix) => {
          const response = await fetch(new URL(prefix + '/v1/models', url), { headers });
          assert.equal(response.status, 200);
          return (await response.json()).data.map((m) => m.id);
        };
        assert.deepEqual(await list('/antigravity'), ['Demo__b', 'Demo__c', 'Demo__a']);
        assert.deepEqual(await list('/orca'), ['Demo__c', 'Demo__a', 'Demo__b']);
        assert.deepEqual(await list(''), ['Demo__a', 'Demo__c', 'Demo__b']);

        await handlers.get('gptplus:model:clients:set')({}, { providerId: 'p_demo', modelId: 'a', clients: ['orca', 'antigravity'] });
        assert.equal(ctx.store.get().inject.defaultModel, 'Demo__c', 'invalidated Codex default falls back to Codex order');
        await handlers.get('gptplus:model:delete')({}, { providerId: 'p_demo', modelId: 'b' });
        const afterDelete = ctx.store.get().modelOrders;
        assert.deepEqual(afterDelete, {
          codex: ['a', 'c'].map(key), antigravity: ['c', 'a'].map(key), orca: ['c', 'a'].map(key),
        });

        ctx.store.update((cfg) => {
          cfg.remoteSync.sources.push({ id: 'peer', name: 'Peer', models: [{ providerId: 'origin', modelId: 'model', enabled: true }] });
        });
        const { providerId, modelId, orderKey } = ctx.models().find((model) => model.remote);
        const restoredOrders = Object.fromEntries(Object.entries(afterDelete).map(([client, keys]) => [client, [...keys, orderKey]]));
        ctx.store.update((cfg) => { cfg.modelOrders = restoredOrders; });
        for (const channel of ['gptplus:remote:model:delete', 'gptplus:model:delete']) {
          const hidden = await handlers.get(channel)({}, { providerId, modelId });
          assert.deepEqual(hidden.modelOrders, afterDelete);
          assert.deepEqual(ctx.store.get().modelOrder, afterDelete.codex);
          const restored = await handlers.get('gptplus:remote:model:restore')({}, { providerId, modelId });
          assert.deepEqual(restored.modelOrders, restoredOrders);
          assert.deepEqual(ctx.store.get().modelOrder, restoredOrders.codex);
        }
      } finally {
        await ctx.gateway.stop();
        ctx.remoteSync.stop();
        ctx.balanceRuntime.stop();
      }
    })().catch((err) => { console.error(err); process.exitCode = 1; });
  `], {
    cwd: path.resolve(__dirname, '..'), encoding: 'utf8', timeout: 20_000,
    env: { ...process.env, GPTPLUS_HOME: path.join(root, 'app'), CODEX_HOME: path.join(root, 'codex') },
  });
  assert.equal(run.status, 0, run.stderr || run.error?.message);
});

test('per-client provider/model scoping isolates Codex catalog, /v1, /antigravity, /orca and per-client defaultModel', async (t) => {
  const { createStore } = require('../src/core/store.js');
  const { createCatalog } = require('../src/core/catalog.js');
  const { createGateway } = require('../src/core/gateway/server.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gptplus-client-scoping-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = createStore({ configPath: path.join(root, 'config.json') });
  store.load();
  store.update((cfg) => {
    cfg.gateway.token = 'test-scope-token';
    cfg.antigravity = { enabled: true, defaultModel: 'Shared__agy-pref' };
    cfg.orca = { enabled: true, defaultModel: 'Orca专供__orca-only' };
    cfg.providers = [
      {
        id: 'p_codex',
        name: 'Codex专供',
        api: 'openai',
        apiKey: 'k1',
        baseUrl: 'https://upstream.invalid/v1',
        enabled: true,
        clients: ['codex'],
        models: [{ id: 'codex-only', label: 'Codex Only', enabled: true }],
      },
      {
        id: 'p_orca',
        name: 'Orca专供',
        api: 'openai',
        apiKey: 'k2',
        baseUrl: 'https://upstream.invalid/v1',
        enabled: true,
        clients: ['orca'],
        models: [{ id: 'orca-only', label: 'Orca Only', enabled: true }],
      },
      {
        id: 'p_shared',
        name: 'Shared',
        api: 'openai',
        apiKey: 'k3',
        baseUrl: 'https://upstream.invalid/v1',
        enabled: true,
        // 未声明 clients 的旧配置默认对全部三个客户端生效；模型级 clients 再做细粒度收敛
        models: [
          { id: 'all-clients', label: 'All Clients', enabled: true },
          { id: 'agy-pref', label: 'AGY Preferred', enabled: true, clients: ['antigravity'] },
          { id: 'detached', label: 'Detached', enabled: true, clients: [] },
        ],
      },
    ];
  });

  const catalogPath = path.join(root, 'model-catalog.json');
  const catalog = createCatalog({
    store,
    paths: { CATALOG_PATH: catalogPath, CODEX_HOME: path.join(root, 'codex-home') },
  });
  const built = catalog.buildCatalogJson();
  assert.deepEqual(
    built.models.map((m) => m.slug),
    ['Codex专供__codex-only', 'Shared__all-clients'],
    'Codex 模型目录只包含对 codex 启用的模型',
  );

  const gateway = createGateway({
    store,
    fetch: async () => Response.json({
      choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
    }),
  });
  t.after(() => gateway.stop());
  const { url: modelBase } = await gateway.start({ port: 0 });
  const origin = new URL(modelBase).origin;
  const headers = { Authorization: 'Bearer test-scope-token', 'Content-Type': 'application/json' };
  const codexHeaders = { ...headers, 'User-Agent': 'codex/1.0' };

  const agyModels = await (await fetch(`${origin}/antigravity/v1/models`, { headers })).json();
  assert.deepEqual(agyModels.data.map((m) => m.id), ['Shared__agy-pref', 'Shared__all-clients']);
  assert.equal(agyModels.data[0].is_default, true, 'Antigravity 默认模型应置顶并标记 is_default');

  const orcaModels = await (await fetch(`${origin}/orca/v1/models`, { headers })).json();
  assert.deepEqual(orcaModels.data.map((m) => m.id), ['Orca专供__orca-only', 'Shared__all-clients']);
  assert.equal(orcaModels.data[0].is_default, true, 'Orca 默认模型应置顶并标记 is_default');

  const post = (prefix, model, customHeaders = headers) => fetch(`${origin}/${prefix}v1/chat/completions`, {
    method: 'POST',
    headers: customHeaders,
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }], stream: false }),
  });

  // 跨客户端模型请求必须被 404 拦截，防止串用
  assert.equal((await post('', 'Orca专供__orca-only', codexHeaders)).status, 404);
  assert.equal((await post('antigravity/', 'Codex专供__codex-only')).status, 404);
  assert.equal((await post('orca/', 'Shared__agy-pref')).status, 404);
  assert.equal((await post('orca/', 'Shared__detached')).status, 404);

  // 各自归属的模型正常放行
  assert.equal((await post('', 'Codex专供__codex-only', codexHeaders)).status, 200);
  assert.equal((await post('antigravity/', 'Shared__agy-pref')).status, 200);
  assert.equal((await post('orca/', 'Orca专供__orca-only')).status, 200);
  assert.equal((await post('orca/', 'Shared__all-clients')).status, 200);
});

test('portable provider config export/import preserves provider.clients and model.clients', () => {
  const {
    createExportPayload,
    encryptProviderConfigPortable,
    decryptProviderConfig,
    buildImportPreview,
    createImportPlan,
  } = require('../src/core/provider-transfer.js');

  const sourceConfig = {
    inject: { enabled: true, defaultModel: 'Orca专供__claude-orca' },
    providers: [
      {
        id: 'p_orca',
        name: 'Orca专供',
        api: 'anthropic',
        apiKey: 'sk-portable-secret',
        baseUrl: 'https://orca.example/v1',
        enabled: true,
        clients: ['orca', 'antigravity'],
        models: [
          { id: 'claude-orca', label: 'Claude Orca', enabled: true, reasoning: true, clients: ['orca'] },
          { id: 'claude-shared', label: 'Claude Shared', enabled: true, reasoning: false },
        ],
      },
    ],
  };

  const payload = createExportPayload(sourceConfig);
  const encrypted = encryptProviderConfigPortable(payload);
  const decrypted = decryptProviderConfig({
    fileName: 'scoped.gptplus-providers',
    bytes: encrypted,
  });
  const preview = buildImportPreview(decrypted, []);
  assert.deepEqual(preview.providers[0].clients, ['antigravity', 'orca']);
  assert.deepEqual(preview.providers[0].models[0].clients, ['orca']);
  assert.equal(preview.providers[0].models[1].clients, undefined);

  const plan = createImportPlan({
    currentConfig: { providers: [], inject: { enabled: false, defaultModel: null } },
    payload: decrypted,
    decisions: [{ sourceId: 'p_orca', action: 'add' }],
  });
  assert.deepEqual(plan.config.providers[0].clients, ['antigravity', 'orca']);
  assert.deepEqual(plan.config.providers[0].models[0].clients, ['orca']);
  assert.equal(plan.config.providers[0].models[1].clients, undefined);
});

test('provider scope IPC saves once and rewrites the Codex catalog only when its models change', (t) => {
  const { spawnSync } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gptplus-scope-ipc-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = spawnSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const { createContext } = require('./src/core/context.js');
    const { registerIpc } = require('./src/core/ipc.js');
    (async () => {
      const ctx = await createContext({ clientHome: process.env.CODEX_HOME });
      try {
        for (const [id, name] of [['p_shared', 'Shared'], ['p_fallback', 'Fallback']]) {
          ctx.store.upsertProvider({ id, name, baseUrl: 'https://example.invalid', models: [{ id: 'm' }] });
        }
        ctx.store.update((cfg) => {
          cfg.inject.enabled = true;
          cfg.inject.defaultModel = 'Shared__m';
          cfg.antigravity.defaultModel = 'Shared__m';
          cfg.orca.defaultModel = 'Shared__m';
        });
        ctx.syncInjection();
        const handlers = new Map();
        registerIpc({ ipcMain: { handle: (key, fn) => handlers.set(key, fn) }, ctx });
        const setClients = (clients, providerId = 'p_shared') =>
          handlers.get('gptplus:provider:clients:set')({}, { providerId, clients });
        const { CONFIG_PATH, CATALOG_PATH } = ctx.paths;
        const rename = fs.renameSync;
        let writes = [];
        let blockedFile = null;
        fs.renameSync = (from, to) => {
          writes.push(to);
          if (to === blockedFile) {
            blockedFile = null;
            throw new Error('file is locked');
          }
          return rename(from, to);
        };
        try {
          let result = await setClients(['codex', 'orca']);
          assert.deepEqual(writes, [CONFIG_PATH], 'Antigravity: one write, no Codex rewrite');
          assert.equal(result.status.antigravity.defaultModel, null);
          assert.equal(result.status.orca.defaultModel, 'Shared__m');
          assert.deepEqual(result.models.find((m) => m.slug === 'Shared__m').assignedClients, ['codex', 'orca']);
          writes = [];
          result = await setClients(['codex']);
          assert.deepEqual(writes, [CONFIG_PATH], 'Orca: one write, no Codex rewrite');
          assert.equal(result.status.orca.defaultModel, null);

          const diskBefore = fs.readFileSync(CONFIG_PATH);
          const catalogBefore = fs.readFileSync(CATALOG_PATH);
          const writeBefore = ctx.status().codex.lastWrite;
          for (const file of [CATALOG_PATH, CONFIG_PATH]) {
            blockedFile = file;
            await assert.rejects(setClients([]), /file is locked/);
            assert.deepEqual(fs.readFileSync(CONFIG_PATH), diskBefore);
            assert.deepEqual(fs.readFileSync(CATALOG_PATH), catalogBefore);
            assert.deepEqual(ctx.store.getProvider('p_shared').clients, ['codex']);
            assert.deepEqual(ctx.status().codex.lastWrite, writeBefore, 'a rollback must not announce a new Codex write');
          }

          writes = [];
          result = await setClients([]);
          assert.equal(writes.filter((file) => file === CONFIG_PATH).length, 1);
          assert.equal(writes.filter((file) => file === CATALOG_PATH).length, 1);
          assert.equal(result.status.inject.defaultModel, 'Fallback__m');
          assert.deepEqual(JSON.parse(fs.readFileSync(CATALOG_PATH)).models.map((m) => m.slug), ['Fallback__m']);

          ctx.store.upsertProvider({ id: 'p_idle', name: 'Idle', baseUrl: 'https://example.invalid',
            clients: ['orca'], models: [{ id: 'm', enabled: false }] });
          writes = [];
          await setClients(['codex', 'orca'], 'p_idle');
          assert.deepEqual(writes, [CONFIG_PATH], 'assigning a disabled model must not rewrite the Codex catalog');

          writes = [];
          const setModelClients = handlers.get('gptplus:model:clients:set');
          result = await setModelClients({}, { providerId: 'p_idle', modelId: 'm', clients: ['orca'], ensureEnabled: true });
          assert.deepEqual(writes, [CONFIG_PATH], 'enabling a model for Orca only must not rewrite the Codex catalog');
          assert.deepEqual(result.models.find((m) => m.slug === 'Idle__m').assignedClients, ['orca']);

          ctx.store.update((cfg) => {
            cfg.remoteSync.sources.push({ id: 'test-peer', name: 'Peer', clients: ['orca'],
              models: [{ providerId: 'peer-provider', modelId: 'peer-model', enabled: true, clients: ['orca'] }] });
          });
          const peerProvider = ctx.models().find((m) => m.remote).providerId;
          writes = [];
          result = await setClients(['antigravity', 'orca'], peerProvider);
          assert.deepEqual(writes, [CONFIG_PATH], 'remote provider scopes must also save once');
          assert.deepEqual(result.models.find((m) => m.remote).assignedClients, ['antigravity', 'orca']);

          result = await setClients([], 'p_fallback');
          assert.equal(result.status.inject.enabled, false, 'the last Codex model still disables injection');
        } finally {
          fs.renameSync = rename;
        }
      } finally {
        ctx.remoteSync.stop();
        ctx.balanceRuntime.stop();
      }
    })().catch((err) => { console.error(err); process.exitCode = 1; });
  `], {
    cwd: path.resolve(__dirname, '..'), encoding: 'utf8', timeout: 20_000,
    env: { ...process.env, GPTPLUS_HOME: path.join(root, 'app'), CODEX_HOME: path.join(root, 'codex') },
  });
  assert.equal(run.status, 0, run.stderr || run.error?.message);
});

test('Antigravity auto-compact setting persists and only changes the next direct gateway launch', async (t) => {
  const { createStore } = require('../src/core/store.js');
  const { registerClientIpc } = require('../src/core/client-ipc.js');
  const { createAntigravityCli } = require('../src/core/antigravity-cli.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gptplus-agy-setting-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const configPath = path.join(root, 'config.json');
  const store = createStore({ configPath });
  store.update((config) => { config.antigravity.enabled = true; });
  const env = { agy_cli_auto_compact_override: '90%' };
  const launches = [];
  const antigravity = createAntigravityCli({ env, resolve: () => 'agy.exe',
    gateway: { getState: () => ({ running: true, url: 'http://127.0.0.1:18120' }), authHeaders: () => ({ Authorization: 'Bearer local-key' }) },
    run: async (_exe, _args, options) => { launches.push(options.env); return { stdout: '1234' }; } });
  const endpoints = new Map();
  registerClientIpc({ handle: (key, fn) => endpoints.set(key, fn), ctx: { store, antigravity },
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [root] }) }, publish: () => store.get().antigravity });
  const save = (threshold) => endpoints.get('gptplus:client:agy-auto-compact')(threshold);
  const launch = () => endpoints.get('gptplus:client:agy-launch')();
  assert.equal(store.get().antigravity.autoCompactThreshold, null);
  assert.equal((await save(' 60% ')).autoCompactThreshold, '60%');
  assert.equal(createStore({ configPath }).get().antigravity.autoCompactThreshold, '60%');
  assert.equal(launches.length, 0);
  for (const bad of ['0%', '101%', '0K', '-1', '0.01', '100K & invalid', 120000, '9007199254740992']) {
    assert.throws(() => save(bad), /自动压缩阈值/);
  }
  assert.equal(store.get().antigravity.autoCompactThreshold, '60%');
  await launch();
  assert.equal(launches[0].AGY_CLI_AUTO_COMPACT_OVERRIDE, '60%');
  assert.equal(launches[0].agy_cli_auto_compact_override, undefined);
  assert.equal(env.agy_cli_auto_compact_override, '90%');
  for (const [input, expected] of [['120000', '120000'], [' 120k ', '120K'], ['0.5M', '0.5M']]) {
    assert.equal((await save(input)).autoCompactThreshold, expected);
  }
  store.update((config) => { config.antigravity.enabled = false; });
  await launch();
  assert.equal(launches[1].AGY_LLM_GATEWAY_URL, undefined);
  assert.equal(launches[1].AGY_CLI_AUTO_COMPACT_OVERRIDE, undefined);
  assert.equal(launches[1].agy_cli_auto_compact_override, '90%');
  store.update((config) => { config.antigravity.enabled = true; });
  assert.equal((await save('')).autoCompactThreshold, null);
  await launch();
  assert.equal(Object.keys(launches[2]).some((key) => key.toUpperCase() === 'AGY_CLI_AUTO_COMPACT_OVERRIDE'), false);
});

test('Antigravity migrates only a nonempty unanimous set of valid legacy windows', () => {
  const { normalizeConfig } = require('../src/core/store.js');
  for (const [legacy, expected] of [
    [{ 'p::one': 400000 }, 400000],
    [{ 'p::one': 400000, 'p::two': 400000, 'p::invalid': '500000' }, 400000],
    [{ 'p::one': 400000, 'p::two': 500000 }, null],
    [{ 'p::invalid': 99999 }, null],
    [{}, null],
    [undefined, null],
  ]) {
    const cfg = normalizeConfig({ antigravity: { modelContextWindows: legacy }, orca: { modelContextWindows: legacy } });
    assert.equal(cfg.antigravity.contextWindow, expected);
    assert.equal(cfg.orca.contextWindow, null, 'never migrate the shared legacy value to Orca');
    assert.equal(Object.hasOwn(cfg.antigravity, 'modelContextWindows'), false);
  }
  for (const [raw, expected] of [[100000, 100000], [10000000, 10000000], [null, null], ['400000', null], [10000001, null]]) {
    const cfg = normalizeConfig({
      antigravity: { contextWindow: raw, modelContextWindows: { 'p::one': 500000 } },
      orca: { contextWindow: raw },
    });
    assert.equal(cfg.antigravity.contextWindow, expected, 'an explicitly set value must take precedence over legacy data');
    assert.equal(cfg.orca.contextWindow, expected);
  }
});

test('AGY catalog accepts valid client limits even when no models are assigned', () => {
  const { buildAgyCatalog } = require('../src/core/antigravity-models.js');
  assert.deepEqual(buildAgyCatalog([], 100000), { models: [] });
  for (const invalid of [null, undefined, NaN, 99999, 10000001, '400000', 400000.5]) {
    assert.equal(buildAgyCatalog([{ slug: 'demo' }], invalid), null);
  }
});

test('Antigravity and Orca negotiate independent overall windows without changing ordinary catalogs', async (t) => {
  const { createStore } = require('../src/core/store.js');
  const { registerClientIpc } = require('../src/core/client-ipc.js');
  const { createGateway } = require('../src/core/gateway/server.js');
  const { createAntigravityCli } = require('../src/core/antigravity-cli.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gptplus-agy-context-'));
  const configPath = path.join(root, 'config.json');
  const store = createStore({ configPath });
  const gateway = createGateway({ store });
  t.after(async () => { await gateway.stop(); fs.rmSync(root, { recursive: true, force: true }); });
  const modelLimits = { contextWindow: 800000, autoCompactTokenLimit: 600000 };
  store.update((cfg) => {
    cfg.modelLimits = modelLimits;
    cfg.antigravity.enabled = true;
    cfg.antigravity.defaultModel = 'Demo__vendor/wide';
    cfg.antigravity.autoCompactThreshold = '80%';
    cfg.orca.enabled = true;
    cfg.providers = [{ id: 'p_demo', name: 'Demo', baseUrl: 'https://example.invalid', models: [
      { id: 'standard' }, { id: 'vendor/wide' }, { id: 'off', enabled: false },
      { id: 'orca-only', clients: ['orca'] }, { id: 'agy-only', clients: ['antigravity'] },
    ] }];
  });
  const { url } = await gateway.start({ port: 0 });
  const auth = gateway.authHeaders();
  const launches = [];
  const antigravity = createAntigravityCli({ gateway, env: { AGY_LLM_GATEWAY_HEADERS: 'X-Old: 1' }, resolve: () => 'agy.exe',
    run: async (_exe, _args, options) => { launches.push(options.env); return { stdout: '1234' }; } });
  const handlers = new Map();
  registerClientIpc({ handle: (key, fn) => handlers.set(key, fn), ctx: { store, antigravity },
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [root] }) },
    publish: () => store.get() });
  const save = handlers.get('gptplus:client:agy-context-window');
  let saved = save({ windowTokens: 400000 });
  assert.equal(saved.antigravity.contextWindow, 400000);
  assert.equal(saved.orca.contextWindow, null);
  saved = save({ client: 'orca', windowTokens: 500000 });
  assert.equal(saved.orca.contextWindow, 500000);
  assert.equal(saved.antigravity.contextWindow, 400000);
  const persisted = createStore({ configPath }).get();
  assert.equal(persisted.antigravity.contextWindow, 400000);
  assert.equal(persisted.orca.contextWindow, 500000);
  assert.deepEqual(persisted.modelLimits, modelLimits);
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(configPath, 'utf8')).antigravity, 'modelContextWindows'), false);
  for (const client of ['antigravity', 'orca']) {
    for (const windowTokens of [NaN, 400000.5, '400000', 0, 99999, 10000001]) {
      assert.throws(() => save({ client, windowTokens }), /上下文窗口须为 100,000–10,000,000 Token 的整数/);
    }
  }
  assert.throws(() => save({ client: 'codex', windowTokens: 300000 }), /不支持设置上下文窗口的客户端/);

  await handlers.get('gptplus:client:agy-launch')();
  assert.equal(launches[0].AGY_LLM_GATEWAY_HEADERS, 'X-Gptplus-Agy-Catalog: 1');
  assert.equal(launches[0].AGY_CLI_AUTO_COMPACT_OVERRIDE, '80%');
  const marker = { 'X-Gptplus-Agy-Catalog': '1' };
  const get = (route, headers) => fetch(new URL(route, url), { headers });
  const agyRoute = '/antigravity/v1/models';
  const orcaRoute = '/orca/v1/models';
  const agyIds = ['Demo__vendor/wide', 'Demo__standard', 'Demo__agy-only'];
  const orcaIds = ['Demo__standard', 'Demo__vendor/wide', 'Demo__orca-only'];
  for (const route of [agyRoute, orcaRoute]) {
    assert.equal((await get(route, marker)).status, 401);
    assert.equal((await get(route, { ...auth, ...marker, Origin: 'https://example.invalid' })).status, 403);
  }
  const assertCatalog = async (route, ids, inputTokenLimit) => {
    const response = await get(route, { ...auth, ...marker });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { models: ids.map((id) => ({ name: `models/${id}`, inputTokenLimit })) });
  };
  const assertOrdinary = async (route, headers, ids) => {
    const response = await get(route, headers);
    assert.equal(response.status, 200);
    const ordinary = await response.json();
    assert.equal(ordinary.object, 'list');
    assert.equal(ordinary.models, undefined);
    assert.ok(ordinary.data.every((entry) => entry.object === 'model' && !Object.hasOwn(entry, 'inputTokenLimit')));
    if (ids) assert.deepEqual(ordinary.data.map((entry) => entry.id), ids);
    else assert.ok(ordinary.data.some((entry) => entry.id === 'Demo__vendor/wide'));
  };
  await assertCatalog(agyRoute, agyIds, 400000);
  await assertCatalog(orcaRoute, orcaIds, 500000);
  await assertOrdinary(agyRoute, auth, agyIds);
  await assertOrdinary(orcaRoute, auth, orcaIds);
  await assertOrdinary(orcaRoute, { ...auth, 'X-Gptplus-Agy-Catalog': '0' }, orcaIds);
  await assertOrdinary('/v1/models', { ...auth, ...marker });

  assert.equal(save({ client: 'orca', windowTokens: null }).orca.contextWindow, null);
  await assertOrdinary(orcaRoute, { ...auth, ...marker }, orcaIds);
  await assertCatalog(agyRoute, agyIds, 400000);
  assert.equal(save().antigravity.contextWindow, null, 'omitted arguments reset Antigravity to its default');
  await assertOrdinary(agyRoute, { ...auth, ...marker }, agyIds);
  const reset = createStore({ configPath }).get();
  assert.equal(reset.antigravity.contextWindow, null);
  assert.equal(reset.orca.contextWindow, null);
  assert.equal(reset.antigravity.autoCompactThreshold, '80%');
  assert.deepEqual(reset.modelLimits, modelLimits);
  store.update((cfg) => { cfg.antigravity.enabled = false; });
  await handlers.get('gptplus:client:agy-launch')();
  assert.equal(launches[1].AGY_LLM_GATEWAY_HEADERS, undefined);
});
