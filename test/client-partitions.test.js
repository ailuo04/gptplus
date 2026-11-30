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
  assert.doesNotMatch(nav, /data-view="(?:codex|antigravity|orca)"/);
  const routes = [...nav.matchAll(/data-view="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(routes[routes.indexOf('models') + 1], 'clients');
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

test('MCP migration only adds compatible servers, preserves the target, and captures its original snapshot', (t) => {
  const { createConfigFiles } = require('../src/core/client-config-files.js');
  const { createClientConfig } = require('../src/core/client-config.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gptplus-mcp-merge-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = createConfigFiles(path.join(root, 'backups'));
  const codexFile = files.file('codex', path.join(root, 'config.toml'), 'toml');
  codexFile.save('[mcp_servers.new]\ncommand="node"\nargs=["example.js"]\n[mcp_servers.old]\ncommand="other"\n[mcp_servers.private]\ncommand="node"\nenv={ TOKEN="secret" }\n', codexFile.read().revision);
  const config = createClientConfig({ files, codexFile, home: root });
  const target = config.document('mcp_config.json');
  const initial = '{"mcpServers":{"old":{"command":"saved"}},"unrelated":true}';
  const saved = target.save(initial, target.read().revision);
  const result = config.syncMcp(null, saved.revision);
  assert.equal(result.added, 1);
  assert.deepEqual(result.skipped, ['old', 'private']);
  assert.deepEqual(JSON.parse(result.text), { mcpServers: { old: { command: 'saved' }, new: { command: 'node', args: ['example.js'] } }, unrelated: true });
  assert.equal(target.restore(result.backups[0].id, result.revision).text, initial);
});
