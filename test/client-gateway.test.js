'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../src/core/store.js');
const { createAntigravityCli } = require('../src/core/antigravity-cli.js');
const { createOrcaController } = require('../src/core/orca-controller.js');
const { registerIpc } = require('../src/core/ipc.js');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gptplus-client-gateway-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function register(ctx, { dialog, shell } = {}) {
  const handlers = new Map();
  registerIpc({ ipcMain: { handle: (key, handler) => handlers.set(key, handler) }, ctx: {
    status: () => ctx.store.get(), onLogEvent() {}, log() {}, ...ctx,
  }, dialog, shell });
  return (channel, ...args) => handlers.get(`gptplus:${channel}`)({}, ...args);
}

const gateway = {
  getState: () => ({ running: true, url: 'http://127.0.0.1:18120' }),
  authHeaders: () => ({ Authorization: 'Bearer gateway-token' }),
};

test('Antigravity channel persists loopback settings while the gateway is stopped and restores the original user environment', async (t) => {
  const root = tempDir(t);
  const stateFilePath = path.join(root, 'backups', 'agy-user-env-state.json');
  const store = createStore({ configPath: path.join(root, 'config.json') });
  store.update((cfg) => { cfg.gateway = { enabled: false, port: 18120, token: 'gateway-token' }; });
  const original = {
    AGY_LLM_GATEWAY_URL: 'https://example.invalid', AGY_LLM_GATEWAY_API_KEY: '',
    AGY_LLM_GATEWAY_HEADERS: 'Authorization: original', AGY_CLI_AUTO_COMPACT_OVERRIDE: '70%',
    NO_PROXY: 'one.example, two.example', UNRELATED: 'untouched',
  };
  const values = { ...original };
  const userEnv = {
    readAll: async () => ({ values: { ...values } }),
    applyPatch: async (patch) => { for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete values[key]; else values[key] = value;
    } },
  };
  const makeCli = () => createAntigravityCli({ userEnv, stateFilePath, getConfig: () => store.get(), resolve: () => null });
  const handlersFor = (antigravity) => register({ store, antigravity, syncAntigravityEnv: antigravity.syncUserEnv,
    gateway: { getState: () => ({ running: false }) } });
  let call = handlersFor(makeCli());
  await call('client:channel-set', { target: 'antigravity', enabled: true });
  assert.equal(store.get().antigravity.enabled, true);
  assert.deepEqual(values, {
    AGY_LLM_GATEWAY_URL: 'http://127.0.0.1:18120/antigravity', AGY_LLM_GATEWAY_API_KEY: 'gateway-token',
    AGY_LLM_GATEWAY_WIRE_PROTOCOL: 'openai', AGY_LLM_GATEWAY_HEADERS: 'X-Gptplus-Agy-Catalog: 1',
    NO_PROXY: 'one.example, two.example,127.0.0.1', UNRELATED: 'untouched',
  });
  assert.equal((await call('client:agy-status')).envInjected, true);
  assert.ok(fs.existsSync(stateFilePath));
  await call('client:agy-auto-compact', ' 60% ');
  assert.equal(values.AGY_CLI_AUTO_COMPACT_OVERRIDE, '60%');
  call = handlersFor(makeCli()); // Simulate a fresh app session, with the original snapshot on disk.
  store.update((cfg) => { cfg.gateway.token = ''; });
  await call('gateway:set', { port: 18121 });
  assert.equal(values.AGY_LLM_GATEWAY_URL, 'http://127.0.0.1:18121/antigravity');
  assert.notEqual(values.AGY_LLM_GATEWAY_API_KEY, 'gateway-token');
  assert.ok(store.get().gateway.token);
  assert.equal(values.AGY_LLM_GATEWAY_API_KEY, store.get().gateway.token);
  assert.equal(values.NO_PROXY, 'one.example, two.example,127.0.0.1');
  await call('client:agy-auto-compact', '');
  assert.equal(Object.hasOwn(values, 'AGY_CLI_AUTO_COMPACT_OVERRIDE'), false);
  values.NO_PROXY += ',added.example';
  await call('client:channel-set', { target: 'antigravity', enabled: false });
  assert.deepEqual(values, { ...original, NO_PROXY: 'one.example, two.example,added.example' });
  assert.equal(fs.existsSync(stateFilePath), false);
  assert.equal((await call('client:agy-status')).envInjected, false);
});

test('Antigravity channel rolls back settings if its user environment cannot be written or restored', async (t) => {
  const root = tempDir(t);
  const configPath = path.join(root, 'config.json');
  const store = createStore({ configPath });
  const stateFilePath = path.join(root, 'agy-user-env-state.json');
  let fail = true;
  const values = { NO_PROXY: '127.0.0.1,example.invalid' };
  const userEnv = { readAll: () => ({ values: { ...values } }), applyPatch: (patch) => {
    if (fail) throw new Error('user environment blocked');
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete values[key]; else values[key] = value;
    }
  } };
  const antigravity = createAntigravityCli({ userEnv, stateFilePath, getConfig: () => store.get() });
  const call = register({ store, antigravity, syncAntigravityEnv: antigravity.syncUserEnv });
  const set = (enabled) => call('client:channel-set', { target: 'antigravity', enabled });
  await assert.rejects(set(true), /user environment blocked/);
  assert.equal(createStore({ configPath }).get().antigravity.enabled, false);
  assert.equal(fs.existsSync(stateFilePath), false);
  fail = false;
  store.update((cfg) => { cfg.gateway.token = ' '; });
  await assert.rejects(set(true), /访问令牌/);
  assert.deepEqual(values, { NO_PROXY: '127.0.0.1,example.invalid' });
  store.update((cfg) => { cfg.gateway.token = 'new-token'; });
  await set(true);
  fail = true;
  await assert.rejects(set(false), /user environment blocked/);
  assert.equal(store.get().antigravity.enabled, true);
  assert.ok(fs.existsSync(stateFilePath));
  fail = false;
  await set(false);
  assert.deepEqual(values, { NO_PROXY: '127.0.0.1,example.invalid' });
});

for (const mode of ['stopped', 'mounted', 'plain']) test(`Orca gateway open: ${mode}`, async (t) => {
  const dir = tempDir(t);
  const exe = path.join(dir, 'resources', 'bin', 'orca.exe');
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Orca.exe'), '');
  const calls = [];
  let pid = mode === 'stopped' ? null : 41;
  const orca = createOrcaController({ gateway, resolve: () => exe, env: { AGY_LLM_GATEWAY_URL: 'http://127.0.0.1:18120/antigravity' },
    run: async (_, args, { env }) => {
      if (args[0] === 'status') return { stdout: JSON.stringify({ ok: true, result: { app: {
        running: pid !== null, pid, gatewayMounted: mode === 'mounted' || (pid === 42 ? null : false),
      } } }) };
      if (args[0] === 'open') {
        calls.push(['open', env.AGY_LLM_GATEWAY_URL]);
        pid ??= 42;
        return { stdout: '{"ok":true,"result":{}}' };
      }
      const command = args.at(-1);
      if (command.includes('CloseMainWindow')) {
        calls.push(['close', env.GPTPLUS_ORCA_APP]); pid = null; return { stdout: '' };
      }
      calls.push(['activate', command]);
      return { stdout: 'True\r\n' };
    } });
  if (mode === 'plain') {
    await assert.rejects(orca.openGateway('', { allowRestart: false }), /确认/);
    assert.deepEqual(calls, []);
  }
  const result = await orca.openGateway('');
  assert.equal(result.activated, true);
  assert.equal(result.restarted, mode === 'plain');
  assert.equal(result.launchedWithGateway, mode !== 'mounted');
  assert.deepEqual(calls.slice(0, -1), [
    ...(mode === 'plain' ? [['close', path.join(dir, 'Orca.exe')]] : []),
    ['open', mode === 'mounted' ? undefined : 'http://127.0.0.1:18120/orca'],
  ]);
  assert.match(calls.at(-1)[1], mode === 'mounted' ? /AppActivate\(41\)/ : /AppActivate\(42\)/);
  if (mode === 'stopped') {
    calls.length = 0;
    const reopened = await orca.openGateway('');
    assert.equal(reopened.restarted, false);
    assert.equal(reopened.launchedWithGateway, true);
    assert.deepEqual(calls[0], ['open', undefined]);
  }
});

test('Orca executable dialog defaults to the CLI and reveals it in Explorer; gateway IPC enforces channel and consent', async (t) => {
  const dir = tempDir(t);
  const exe = path.join(dir, 'resources', 'bin', 'orca.exe');
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  fs.writeFileSync(exe, '');
  const store = createStore({ configPath: path.join(dir, 'config.json') });
  const opened = [];
  const dialog = { showOpenDialog: (options) => {
    assert.equal(options.defaultPath, exe);
    assert.deepEqual(options.properties, ['openFile', 'showHiddenFiles']);
    return { canceled: false, filePaths: [exe] };
  } };
  const orca = createOrcaController({ env: { PATH: path.dirname(exe) } });
  const launch = [];
  orca.openGateway = (...args) => launch.push(args);
  let call = register({ store, orca }, { dialog, shell: { showItemInFolder: (selected) => opened.push(selected) } });
  await assert.rejects(call('client:orca-open-gateway'), /请先开启 Orca 网关通道/);
  await call('client:orca-executable');
  assert.equal(store.get().orca.executablePath, exe);
  assert.deepEqual(await call('client:orca-open-folder'), { ok: true, path: path.dirname(exe) });
  assert.deepEqual(opened, [exe]);
  await call('client:channel-set', { target: 'orca', enabled: true });
  await call('client:orca-open-gateway');
  await call('client:orca-open-gateway', { allowRestart: true });
  assert.deepEqual(launch, [[exe, { allowRestart: false }], [exe, { allowRestart: true }]]);
  call = register({ store, orca }, { shell: { openPath: (dir) => { opened.push(dir); return ''; } } });
  assert.equal((await call('client:orca-open-folder')).ok, true);
  assert.equal(opened.at(-1), path.dirname(exe));
  fs.unlinkSync(exe);
  assert.equal((await call('client:orca-open-folder')).ok, false);
});

test('Antigravity uses no system user-environment adapter by default, even when channel settings are enabled', async (t) => {
  const stateFilePath = path.join(tempDir(t), 'agy-user-env-state.json');
  const getConfig = () => ({ antigravity: { enabled: true }, gateway: { port: 18120, token: 'test-token' } });
  const forbidden = () => assert.fail('test must not invoke any PowerShell registry command');
  for (const options of [{}, { allowSystemUserEnv: true, env: { GPTPLUS_SMOKE_DIR: '' } }]) {
    const cli = createAntigravityCli({ ...options, stateFilePath, getConfig, run: forbidden, resolve: () => null });
    await cli.syncUserEnv();
    assert.equal((await cli.status()).envInjected, false);
  }
  assert.equal(fs.existsSync(stateFilePath), false);
});

test('context startup reconciles enabled Antigravity against the configured port without needing a running gateway', (t) => {
  const { spawnSync } = require('node:child_process');
  const root = tempDir(t);
  const result = spawnSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    const paths = require('./src/core/paths.js');
    const { createStore } = require('./src/core/store.js');
    const { createContext } = require('./src/core/context.js');
    const store = createStore({ configPath: paths.CONFIG_PATH });
    store.update(cfg => { cfg.gateway = { enabled: false, port: 19283, token: 'boot-token' }; cfg.antigravity.enabled = true; });
    let written;
    const applied = new Promise(resolve => { written = resolve; });
    (async () => {
      const ctx = await createContext({ antigravityUserEnv: {
        readAll: () => ({ values: {} }), applyPatch: written,
      } });
      let timeout;
      try {
        const env = await Promise.race([applied, new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('startup did not synchronize')), 3000);
        })]);
        assert.equal(env.AGY_LLM_GATEWAY_URL, 'http://127.0.0.1:19283/antigravity');
        assert.equal(env.AGY_LLM_GATEWAY_API_KEY, 'boot-token');
      } finally { clearTimeout(timeout); ctx.remoteSync.stop(); }
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `], { cwd: path.join(__dirname, '..'), env: { ...process.env, GPTPLUS_HOME: root, CODEX_HOME: path.join(root, 'codex') },
    encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});

test('Orca file picker falls back to the hidden installation directory and then to LocalAppData', async (t) => {
  const root = tempDir(t);
  const installBin = path.join(root, 'Programs', 'orca', 'resources', 'bin');
  const before = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  t.after(() => { if (before === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = before; });
  const store = createStore({ configPath: path.join(root, 'config.json') });
  const orca = createOrcaController({ env: {} });
  const defaults = [];
  const call = register({ store, orca }, { dialog: { showOpenDialog: ({ defaultPath }) => {
    defaults.push(defaultPath);
    return { canceled: true, filePaths: [] };
  } } });
  fs.mkdirSync(installBin, { recursive: true });
  assert.equal(await call('client:orca-executable'), null);
  fs.rmdirSync(installBin);
  assert.equal(await call('client:orca-executable'), null);
  assert.deepEqual(defaults, [installBin, root]);
});
