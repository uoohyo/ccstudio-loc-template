const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const source = fs.readFileSync(path.join(__dirname, '../extension.cjs'), 'utf8');
const ui = require('../translations/extension-ui.json');

async function fixture({ managed = false, automatic = false, disabled = false, deferred = false, apply = false, pendingPrompt = false, mismatch = false, omitConfigEnv = false, orphaned = false } = {}) {
    const state = new Map(deferred ? [['setupOffered', true]] : []);
    const calls = [], commands = new Map(), errors = [];
    let config = managed || automatic || disabled ? { enabled: managed || automatic, node: 'C:\\ccs\\node.exe', configDir: 'C:\\profile\\config' } : undefined;
    const context = { subscriptions: [], extensionPath: 'C:\\extensions\\pack', extension: { packageJSON: { name: 'test-pack', displayName: 'Test' } },
        globalStorageUri: { fsPath: 'C:\\profile\\config\\globalStorage\\test-pack' }, globalState: { get: k => state.get(k), update: async (k, v) => state.set(k, v) } };
    const vscode = {
        env: { appName: 'CCStudio IDE', appRoot: 'C:\\ccs\\resources\\app.asar' },
        workspace: { workspaceFile: { fsPath: 'C:\\projects\\my project.code-workspace' } },
        window: {
            createOutputChannel: () => ({ appendLine: () => {}, dispose: () => {} }),
            showInformationMessage: async (message, ...actions) => { calls.push(['message', message]); if (pendingPrompt) return new Promise(() => {}); return apply ? actions[0] : undefined; },
            showErrorMessage: message => errors.push(message)
        },
        commands: {
            registerCommand: (id, fn) => { commands.set(id, fn); return { dispose() {} }; },
            executeCommand: async id => { calls.push(['execute', id]); }
        }
    };
    const modules = {
        vscode, './translations/extension-ui.json': ui, 'node:path': path.win32, 'node:util': require('node:util'),
        'node:fs/promises': { readFile: async filename => { if (filename.endsWith('bootstrap.json') && !config) { const error = new Error('Not configured'); error.code = 'ENOENT'; throw error; } return filename.endsWith('.launcher.lock') ? '456' : JSON.stringify(filename.endsWith('sources.lock.json') ? { appAsarSha256: 'expected' } : config); },
            access: async () => {}, writeFile: async (file, value) => { if (file.endsWith('bootstrap.json')) config = JSON.parse(value); else calls.push(['restart-request', file]); } },
        'node:child_process': {
            spawn: (_exe, args) => { calls.push(['spawn', args]); const child = new EventEmitter(); child.unref = () => {}; queueMicrotask(() => child.emit('spawn')); return child; },
            execFile: (_exe, args, _options, callback) => { calls.push(['shortcut', args]); callback(null, ''); }
        },
        './tools/bootstrap.cjs': {
            findInstallation: async () => 'C:\\ti\\ccs\\theia\\ccstudio.exe',
            verifyInstallation: async () => { if (mismatch) throw Error('Unsupported version'); },
            prepare: async (_storage, value) => { config = value; calls.push(['prepare', value]); }
        }
    };
    const exports = {};
    vm.runInNewContext(source, { exports, require: name => { assert(name in modules, name); return modules[name]; },
        process: { kill: pid => { assert.equal(pid, 456); if (orphaned) { const error = new Error('Process exited'); error.code = 'ESRCH'; throw error; } }, platform: 'win32', execPath: 'C:\\ccs\\node.exe', env: { LOCALAPPDATA: 'C:\\local', ...(omitConfigEnv ? {} : {THEIA_CONFIG_DIR: 'C:\\profile\\config'}), THEIA_PARENT_PID: '123', ...(managed ? { CCSTUDIO_LOC_MANAGED: '1' } : {}) } } });
    await exports.activate(context);
    await new Promise(resolve => setImmediate(resolve));
    return { state, calls, commands, errors, config: () => config };
}

test('accepting setup preserves the workspace and starts the companion before closing CCS', async () => {
    const f = await fixture({ apply: true });
    assert.equal(f.config().enabled, true);
    assert.equal(f.config().workspace, 'C:\\projects\\my project.code-workspace');
    assert.equal(f.config().configDir, 'C:\\profile\\config');
    assert(f.calls.some(c => c[0] === 'message'));
    assert(!f.commands.has('ccs.relaunch'));
    const spawn = f.calls.findIndex(c => c[0] === 'spawn');
    assert.equal(f.calls[spawn][1].at(-1), '123');
    assert(spawn < f.calls.findIndex(c => c[0] === 'execute' && c[1] === 'ccs.exit'));
});

test('configured normal startup reroutes without another setup prompt', async () => {
    const f = await fixture({ automatic: true });
    assert(f.calls.some(c => c[0] === 'spawn'));
    assert(!f.calls.some(c => c[0] === 'message' || c[0] === 'shortcut'));
});

test('managed startup avoids loops and reroutes only the relaunch command', async () => {
    const f = await fixture({ managed: true });
    assert(!f.calls.some(c => c[0] === 'spawn'));
    assert.deepEqual([...f.commands.keys()].filter(k => k.startsWith('ccs.')), ['ccs.relaunch']);
    await f.commands.get('ccs.relaunch')();
    assert(f.calls.some(c => c[0] === 'restart-request'));
    assert(!f.calls.some(c => c[0] === 'spawn'));
    assert(f.calls.some(c => c[0] === 'execute' && c[1] === 'ccs.exit'));
});

test('disable persists the setting without exiting the running IDE', async () => {
    const f = await fixture({ managed: true });
    await f.commands.get('ccstudioLoc.disable')();
    assert.equal(f.config().enabled, false);
    assert(!f.calls.some(c => c[0] === 'spawn' || c[0] === 'execute'));
    await f.commands.get('ccs.relaunch')();
    assert.equal(f.config().enabled, false);
});

test('an unsupported installation cannot close CCS or create startup files', async () => {
    const f = await fixture({ apply: true, mismatch: true });
    assert.equal(f.errors.length, 1);
    assert(!f.calls.some(c => ['prepare', 'spawn', 'execute', 'shortcut'].includes(c[0])));
});

test('disabled and previously deferred setups stay unchanged until manually enabled', async () => {
    for (const options of [{ disabled: true }, { deferred: true }]) {
        const f = await fixture(options);
        assert(!f.calls.some(c => ['prepare', 'shortcut', 'message', 'spawn', 'execute'].includes(c[0])));
        await f.commands.get('ccstudioLoc.enable')();
        assert.equal(f.config().enabled, true);
        assert(f.calls.some(c => c[0] === 'spawn'));
    }
});

test('uses Theia global storage to recover the active configuration directory', async () => {
    const f = await fixture({ apply: true, omitConfigEnv: true });
    assert.equal(f.config().configDir, 'C:\\profile\\config');
});

test('an inherited managed marker without a live companion reconnects automatically', async () => {
    const f = await fixture({ managed: true, automatic: true, orphaned: true });
    assert(f.calls.some(c => c[0] === 'spawn'));
    assert(f.calls.some(c => c[0] === 'execute' && c[1] === 'ccs.exit'));
    assert(!f.commands.has('ccs.relaunch'));
    assert(!f.calls.some(c => c[0] === 'message'));
});


test('first setup waits for consent without preparing files or restarting CCS', async () => {
    const f = await fixture();
    assert(f.calls.some(c => c[0] === 'message'));
    assert(!f.calls.some(c => ['prepare', 'shortcut', 'spawn', 'execute'].includes(c[0])));
    assert.equal(f.config(), undefined);
    assert.equal(f.state.get('setupOffered'), true);
});

test('an unanswered setup notification does not block activation', async () => {
    const f = await fixture({ pendingPrompt: true });
    assert(f.commands.has('ccstudioLoc.enable'));
    assert(!f.calls.some(c => ['prepare', 'spawn', 'execute'].includes(c[0])));
});
