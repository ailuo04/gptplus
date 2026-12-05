'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readAuthenticodeSignature } = require('../tools/verify-signature.cjs');

const ROOT = path.resolve(__dirname, '..');

test('Windows 打包配置使用稳定 appId、安全的内部文件名，并且不发布用户数据', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.main, 'src/main/main.js');
  assert.equal(pkg.build.appId, 'com.ailuo.gptplus');
  assert.equal(pkg.productName, '快乐帮');
  assert.equal(pkg.build.productName, pkg.productName);
  assert.equal(pkg.build.nsis.shortcutName, pkg.productName);
  assert.equal(pkg.build.executableName, 'gpt-plus');
  assert.equal(pkg.build.publish.provider, 'github');
  assert.equal(pkg.build.publish.owner, 'ailuo04');
  assert.equal(pkg.build.publish.repo, 'gptplus');
  assert.equal(pkg.build.asar, true);
  assert.deepEqual(pkg.build.electronLanguages, ['zh-CN', 'en-US']);
  assert.equal(pkg.build.publish.updaterCacheDirName, 'gptplus-updater');
  assert.equal(pkg.build.win.requestedExecutionLevel, 'asInvoker');
  assert.equal(pkg.build.win.signExecutable, true);
  assert.equal(pkg.build.nsis.perMachine, false);
  assert.equal(pkg.build.nsis.include, 'build/installer.nsh');
  assert.equal(pkg.build.nsis.deleteAppDataOnUninstall, false);
  assert.ok(pkg.build.files.includes('src/**/*'));
  assert.equal(pkg.build.files.some((entry) => String(entry).includes('probe')), false);
});

test('Electron preload and main IPC agree on the streamlined client contract', async () => {
  const { registerIpc } = require('../src/core/ipc.js');
  const handlers = new Map();
  registerIpc({ ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) }, ctx: { onLogEvent() {} } });
  let api;
  const invoke = async (channel) => {
    assert.ok(handlers.has(channel), 'missing main IPC handler: ' + channel);
    return channel;
  };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'src/main/preload.cjs'), 'utf8'), {
    process: { argv: [] },
    require(name) {
      assert.equal(name, 'electron');
      return {
        contextBridge: { exposeInMainWorld: (name, value) => { if (name === 'gptplus') api = value; } },
        ipcRenderer: { invoke },
      };
    },
  });
  const clients = {
    getInject: 'inject:get', setInject: 'inject:set', getModelLimits: 'model-limits:get', setModelLimits: 'model-limits:set',
    openCodexFolder: 'codex:open', relaunchChatGpt: 'chatgpt:relaunch', setClientChannel: 'client:channel-set',
    getAgyStatus: 'client:agy-status', launchAgy: 'client:agy-launch', setAgyAutoCompact: 'client:agy-auto-compact',
    setAgyContextWindow: 'client:agy-context-window', openAgyFolder: 'client:agy-open-folder',
    getOrcaStatus: 'client:orca-status', pickOrcaExecutable: 'client:orca-executable', openOrca: 'client:orca-open',
    openOrcaGateway: 'client:orca-open-gateway', openOrcaFolder: 'client:orca-open-folder',
    restartOrca: 'client:orca-restart', setProviderClients: 'provider:clients:set', setModelClients: 'model:clients:set',
    setClientDefaultModel: 'client:default-model:set',
  };
  for (const [method, suffix] of Object.entries(clients)) assert.equal(await api[method](), 'gptplus:' + suffix);
  const retiredMethods = ['getCodexPreview', 'restoreCodexSnapshot', 'pickAgyWorkspace', 'getAgyDocument',
    'saveAgyDocument', 'restoreAgySnapshot', 'syncAgyMcp', 'inspectOrca', 'setOrcaAgent', 'createOrcaChild', 'openOrcaWorkspace'];
  const retiredChannels = ['codex-preview', 'codex-restore', 'workspace-pick', 'agy-doc', 'agy-save', 'agy-restore',
    'agy-mcp-sync', 'orca-inspect', 'orca-agent', 'orca-child', 'orca-worktree-open'];
  for (const method of retiredMethods) assert.equal(Object.hasOwn(api, method), false, method);
  for (const suffix of retiredChannels) assert.equal(handlers.has('gptplus:client:' + suffix), false, suffix);
  assert.equal(Object.keys(api).some((method) => /weixin/i.test(method)), false);
  assert.equal([...handlers.keys()].some((channel) => channel.startsWith('gptplus:weixin:')), false);
});

test('release build requires signing and unsigned build is explicit', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.scripts.dist, /build-release\.cjs/);
  assert.match(pkg.scripts['dist:unsigned'], /build-unsigned\.cjs/);
  const unsignedBuild = fs.readFileSync(path.join(ROOT, 'tools', 'build-unsigned.cjs'), 'utf8');
  assert.match(unsignedBuild, /TEMP: tempDir/);
  assert.match(unsignedBuild, /TMP: tempDir/);
  assert.match(unsignedBuild, /electron-builder', 'cli\.js/);
  assert.match(unsignedBuild, /--config\.win\.signExecutable=false/);
  assert.match(pkg.scripts['verify:signature'], /verify-signature\.cjs/);
  assert.equal(pkg.build.win.signExecutable, true);
});

test('signature verifier preserves an explicit NotSigned status', () => {
  const result = readAuthenticodeSignature(path.join(ROOT, 'package.json'), () => ({
    status: 0,
    stdout: '{"Status":"NotSigned","Subject":""}',
    stderr: '',
  }));
  assert.deepEqual(result, { ok: false, status: 'NotSigned', subject: '' });
});

test('NSIS 覆盖安装会递归结束 gpt++ 的 Electron 进程树', () => {
  const script = fs.readFileSync(path.join(ROOT, 'build', 'installer.nsh'), 'utf8');
  assert.match(script, /StartsWith\('\$INSTDIR'/);
  assert.match(script, /taskkill\.exe \/PID .* \/T \/F/);
  assert.match(script, /taskkill \/IM .* \/T \/F/);
  assert.match(script, /ExecWait .*--quit/);
  assert.match(script, /customCheckAppRunning/);
});

test('NSIS 在删除旧版本前先校验安装目录可重建、可写入', () => {
  const script = fs.readFileSync(path.join(ROOT, 'build', 'installer.nsh'), 'utf8');
  assert.match(script, /!macro GPTPLUS_ENSURE_INSTALL_WRITABLE _RETURN/);
  assert.match(script, /FileOpen \$R7 "\$INSTDIR\\\.\.\\gptplus-install-probe\.tmp" "w"/);
  assert.match(script, /CreateDirectory "\$INSTDIR"/);
  // customCheckAppRunning 是 uninstallOldVersion 之前最后一个钩子，探测必须挂在它里面。
  const checkHook = script.slice(script.indexOf('!macro customCheckAppRunning'));
  assert.match(checkHook, /!insertmacro GPTPLUS_ENSURE_INSTALL_WRITABLE/);
  assert.match(checkHook, /Setup was aborted/);
  assert.match(checkHook, /Quit/);
});

test('NSIS 安装会用程序本体图标重写桌面和开始菜单快捷方式', () => {
  const script = fs.readFileSync(path.join(ROOT, 'build', 'installer.nsh'), 'utf8');
  assert.match(script, /!macro customInstall/);
  assert.match(script, /CreateShortCut "\$newDesktopLink" "\$appExe" "" "\$appExe"/);
  assert.match(script, /CreateShortCut "\$newStartMenuLink" "\$appExe" "" "\$appExe"/);
  assert.match(script, /Delete "\$SMPROGRAMS\\gpt\+\+\\gpt\+\+\.lnk"/);
});

test('安装包图标满足 Windows 打包器的最小尺寸', () => {
  const icon = path.join(ROOT, 'src', 'main', 'assets', 'app-icon-256.png');
  assert.equal(fs.existsSync(icon), true);
  // PNG IHDR：宽度/高度分别位于固定偏移 16/20，避免依赖额外图片库。
  const data = fs.readFileSync(icon);
  assert.deepEqual([...data.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(data.readUInt32BE(16), 256);
  assert.equal(data.readUInt32BE(20), 256);
});
