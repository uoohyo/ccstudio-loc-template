const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const source = fs.readFileSync(path.join(__dirname, '../extension.cjs'), 'utf8');
const ui = require('../translations/extension-ui.json');

async function fixture({ language = 'en', previousLanguage, managed = false, automatic = false, disabled = false, deferred = false, apply = false, pendingPrompt = false, mismatch = false, omitConfigEnv = false, orphaned = false, foreign = false, duplicate = false, prepareError = false, prepareDeferred = false, emptyWindow = false, saveCancelled = false, appName = 'CCStudio IDE', platform = 'win32', initializing = false, pendingLocale, survivingCcs = false } = {}) {
    const state = new Map(deferred ? [['setupOffered', true]] : []);
    if (previousLanguage) state.set('displayLanguage', previousLanguage);
    const calls = [], commands = new Map(), errors = [];
    let config = managed || automatic || disabled ? { enabled: !disabled && (managed || automatic), node: 'C:\\ccs\\node.exe', configDir: 'C:\\profile\\config', ...(pendingLocale ? { pendingLocale } : {}) } : undefined;
    let releasePrepare;
    const context = { subscriptions: [], extensionPath: 'C:\\extensions\\pack', extension: { id: 'example.test-pack', packageJSON: { publisher: 'example', name: 'test-pack', displayName: 'Test', contributes: { localizations: [{ languageId: 'ko', translations: [{id:'vscode'}] }] } } },
        globalStorageUri: { fsPath: 'C:\\profile\\config\\globalStorage\\test-pack' }, globalState: { get: k => state.get(k), update: async (k, v) => state.set(k, v) } };
    const session = (managed || foreign || survivingCcs) && !orphaned ? {owner:foreign ? 'other.pack' : 'example.test-pack', token:'test-token', requestedLocale: initializing ? 'ko' : null, ccsPid:123, launcherPid:456,profile:'C:\\active-profile', ...(survivingCcs ? {orphaned:true} : {})} : undefined;
    const vscode = {
        extensions: { all: duplicate ? [{id:'duplicate.pack',packageJSON:{contributes:{localizations:[{languageId:'ko',translations:[{id:'vscode'}]}]}}}] : [] },
        env: { language, appName, appRoot: 'C:\\ccs\\resources\\app.asar' },
        workspace: { saveAll: async () => !saveCancelled, workspaceFile: emptyWindow ? undefined : { fsPath: 'C:\\projects\\my project.code-workspace' } },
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
        vscode, './translations/extension-ui.json': ui, 'node:path': path.win32, 'node:util': require('node:util'), 'node:crypto': require('node:crypto'),
        'node:fs/promises': { readFile: async filename => { if (filename.endsWith('bootstrap.json') && !config) { const error = new Error('Not configured'); error.code = 'ENOENT'; throw error; } return filename.endsWith('.launcher.lock') ? '456' : JSON.stringify(filename.endsWith('sources.lock.json') ? { appAsarSha256: 'expected' } : config); },
            access: async () => {}, rm: async file => calls.push(['remove', file]), writeFile: async (file, value) => { if (file.endsWith('bootstrap.json')) config = JSON.parse(value); else calls.push([file.endsWith('language-request.json') ? 'language-request' : 'restart-request', file, JSON.parse(value)]); } },
        'node:child_process': {
            spawn: (_exe, args) => { calls.push(['spawn', args]); const child = new EventEmitter(); child.unref = () => {}; queueMicrotask(() => child.emit('spawn')); return child; },
            execFile: () => { throw Error('Extension must not create a shortcut'); }
        },
        './tools/session.cjs': {
            ...require('../tools/session.cjs'),
            locations: () => ({root:'C:\\state',storage:'C:\\state\\profile\\example.test-pack',guard:'C:\\state\\guard.json'}),
            liveSession: async () => session, legacySession: async () => undefined,
            readJson: async filename => filename.endsWith('sources.lock.json') ? {appAsarSha256:'expected'} : filename.includes('profile') && filename.endsWith('bootstrap.json') ? config : undefined,
            writeJson: async (file, value) => { if (file.endsWith('bootstrap.json')) config = value; else calls.push([file.endsWith('language-request.json') ? 'language-request' : file.endsWith('restart-request.json') ? 'restart-request' : 'heartbeat', file, value]); }
        },
        './tools/bootstrap.cjs': {
            findInstallation: async () => 'C:\\ti\\ccs\\theia\\ccstudio.exe',
            verifyInstallation: async () => { if (mismatch) throw Error('Unsupported version'); },
            prepare: async (_storage, value) => { if (prepareDeferred && !releasePrepare && calls.some(call => call[0] === 'message')) await new Promise(resolve => { releasePrepare = resolve; }); if (prepareError) throw Error('Storage unavailable'); config = value; calls.push(['prepare', value]); }
        }
    };
    const exports = {};
    vm.runInNewContext(source, { exports, setInterval:()=>0, clearInterval:()=>{}, require: name => { assert(name in modules, name); return modules[name]; },
        process: { kill: pid => { assert.equal(pid, 456); if (orphaned) { const error = new Error('Process exited'); error.code = 'ESRCH'; throw error; } }, platform, execPath: 'C:\\ccs\\node.exe', env: { LOCALAPPDATA: 'C:\\local', ...(omitConfigEnv ? {} : {THEIA_CONFIG_DIR: 'C:\\profile\\config'}), THEIA_PARENT_PID: '123', ...((managed || foreign) ? { CCSTUDIO_LOC_MANAGED: '1', CCSTUDIO_LOC_OWNER:foreign?'other.pack':'example.test-pack',CCSTUDIO_LOC_SESSION:'test-token' } : {}) } } });
    await exports.activate(context);
    await new Promise(resolve => setImmediate(resolve));
    return { state, calls, commands, errors, config: () => config, releasePrepare: () => releasePrepare() };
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
    const f = await fixture({ automatic: true, language:'ko' });
    assert(f.calls.some(c => c[0] === 'spawn'));
    assert(!f.calls.some(c => c[0] === 'message' || c[0] === 'shortcut'));
});

test('a surviving CCS after companion failure cannot start another session', async () => {
    const f = await fixture({ managed: true, automatic: true, language: 'ko', survivingCcs: true });
    assert(f.errors.some(message => message.includes('companion stopped')));
    assert(!f.calls.some(call => ['prepare', 'spawn', 'execute', 'restart-request'].includes(call[0])));
    assert.equal(f.commands.has('ccs.relaunch'), false);
});

test('managed startup avoids loops and reroutes only the relaunch command', async () => {
    const f = await fixture({ managed: true });
    assert(!f.calls.some(c => c[0] === 'spawn'));
    assert.deepEqual([...f.commands.keys()].filter(k => k.startsWith('ccs.')), ['ccs.relaunch']);
    await f.commands.get('ccs.relaunch')();
    const request = f.calls.find(c => c[0] === 'restart-request');
    assert.equal(request[2].revision, f.config().revision);
    assert(!f.calls.some(c => c[0] === 'spawn'));
    assert(!f.calls.some(c => c[0] === 'execute'));
});

test('disable persists the setting without exiting the running IDE', async () => {
    const f = await fixture({ managed: true });
    await f.commands.get('example.test-pack.disable')();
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
        const f = await fixture({ ...options, apply: true });
        assert(!f.calls.some(c => ['prepare', 'shortcut', 'message', 'spawn', 'execute'].includes(c[0])));
        await f.commands.get('example.test-pack.enable')();
        assert.equal(f.config().enabled, true);
        assert(f.calls.some(c => c[0] === 'spawn'));
    }
});

test('uses Theia global storage to recover the active configuration directory', async () => {
    const f = await fixture({ apply: true, omitConfigEnv: true });
    assert.equal(f.config().configDir, 'C:\\profile\\config');
});

test('an inherited managed marker without a live companion reconnects automatically', async () => {
    const f = await fixture({ managed: true, automatic: true, orphaned: true, language:'ko' });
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
    assert(f.commands.has('example.test-pack.enable'));
    assert(!f.calls.some(c => ['prepare', 'spawn', 'execute'].includes(c[0])));
});


test('a confirmed native display-language change applies without a second prompt', async () => {
    const f = await fixture({ deferred: true, previousLanguage: 'en', language: 'ko' });
    assert(!f.calls.some(c => c[0] === 'message'));
    assert(f.calls.some(c => c[0] === 'spawn'));
    assert.equal(f.state.get('displayLanguage'), 'ko');
});

test('a confirmed native language change can restart a disabled managed session', async () => {
    const f = await fixture({ managed: true, disabled: true, previousLanguage: 'en', language: 'ko', apply: true });
    assert(!f.calls.some(c => c[0] === 'message'));
    assert.equal(f.config().enabled, true);
    assert(f.calls.some(c => c[0] === 'restart-request'));
    assert(!f.calls.some(c => c[0] === 'spawn'));
});

test('a disabled setup stays disabled when the display language has not changed', async () => {
    const f = await fixture({ disabled: true, previousLanguage: 'ko', language: 'ko' });
    assert(!f.calls.some(c => ['message', 'prepare', 'spawn', 'execute'].includes(c[0])));
});


test('the enable command waits for confirmation when translation is disabled', async () => {
    const f = await fixture({ disabled: true });
    await f.commands.get('example.test-pack.enable')();
    assert(f.calls.some(c => c[0] === 'message'));
    assert(!f.calls.some(c => ['prepare', 'spawn', 'execute'].includes(c[0])));
    assert.equal(f.config().enabled, false);
});

test('manual disable requests English without closing a managed CCS', async () => {
    const f = await fixture({ managed: true, language: 'ko' });
    await f.commands.get('example.test-pack.disable')();
    assert.equal(f.config().enabled, false);
    const request = f.calls.find(c => c[0] === 'language-request');
    assert.equal(request[2].locale, 'en');
    assert.equal(request[2].token, 'test-token');
    assert.equal(request[2].ccsPid, 123);
    assert.equal(Number.isInteger(request[2].requestedAt), true);
    assert(!f.calls.some(c => ['spawn', 'execute'].includes(c[0])));
});

test('standard disable carries its English request into the new helper configuration', async () => {
    const f = await fixture({ disabled: true, language: 'ko', apply: true });
    await f.commands.get('example.test-pack.disable')();
    assert.equal(f.config().pendingLocale, 'en');
    assert(f.calls.some(c => c[0] === 'spawn'));
});

test('foreign-owner disable carries its English request across the handoff', async () => {
    const f = await fixture({ foreign: true, automatic: true, language: 'ko', apply: true });
    await f.commands.get('example.test-pack.disable')();
    assert.equal(f.config().pendingLocale, 'en');
    assert(f.calls.some(c => c[0] === 'restart-request'));
    assert(!f.calls.some(c => c[0] === 'language-request'));
});

test('rapid enable and disable apply in approval order', async () => {
    const f = await fixture({ managed: true, apply: true, prepareDeferred: true });
    const enabling = f.commands.get('example.test-pack.enable')();
    await new Promise(resolve => setImmediate(resolve));
    const disabling = f.commands.get('example.test-pack.disable')();
    await new Promise(resolve => setImmediate(resolve));
    f.releasePrepare();
    await Promise.all([enabling, disabling]);
    assert.equal(f.config().enabled, false);
    const request = f.calls.find(c => c[0] === 'restart-request');
    assert.notEqual(request[2].revision, f.config().revision);
    assert(f.calls.some(c => c[0] === 'remove' && c[1].endsWith('restart-request.json')));
});

test('an unanswered enable prompt does not block disable', async () => {
    const f = await fixture({ managed: true, pendingPrompt: true });
    void f.commands.get('example.test-pack.enable')();
    await new Promise(resolve => setImmediate(resolve));
    await f.commands.get('example.test-pack.disable')();
    assert.equal(f.config().enabled, false);
});

test('following a different display language disables translation without replacing that language', async () => {
    const f = await fixture({ managed: true, language: 'ja' });
    await f.commands.get('example.test-pack.disable')(true);
    assert.equal(f.config().enabled, false);
    assert(!f.calls.some(c => ['language-request', 'spawn', 'execute'].includes(c[0])));
});

test('manual disable in a standard Korean session waits for restart confirmation', async () => {
    const f = await fixture({ disabled: true, language: 'ko' });
    await f.commands.get('example.test-pack.disable')();
    assert(f.calls.some(c => c[0] === 'message'));
    assert(!f.calls.some(c => ['language-request', 'spawn', 'execute'].includes(c[0])));
});


test('a different managed pack cannot register native relaunch or auto-restart', async () => {
    const f = await fixture({foreign:true,automatic:true,language:'ko'});
    assert(!f.commands.has('ccs.relaunch'));
    assert(!f.calls.some(c => ['spawn','execute'].includes(c[0])));
});

test('enabling another language hands off to the current owner after confirmation', async () => {
    const f = await fixture({foreign:true,deferred:true,apply:true});
    await f.commands.get('example.test-pack.enable')();
    const request=f.calls.find(c => c[0]==='restart-request');
    assert.equal(request[2].token,'test-token');
    assert.equal(request[2].ccsPid,123);
    assert(!f.calls.some(c => ['spawn','execute'].includes(c[0])));
});

test('overlapping same-locale providers cannot enable a companion', async () => {
    const f = await fixture({duplicate:true,deferred:true,apply:true});
    await f.commands.get('example.test-pack.enable')();
    assert(f.errors.some(e=>e.includes('duplicate.pack')));
    assert(!f.calls.some(c => ['prepare','spawn','execute'].includes(c[0])));
});

test('preparation failure cannot start a companion or close CCS', async () => {
    const f = await fixture({apply:true,prepareError:true});
    assert.equal(f.config(),undefined);
    assert(!f.calls.some(c => ['spawn','execute'].includes(c[0])));
});

test('cancelling Save All cannot spawn a waiting launcher or close CCS', async () => {
    const f = await fixture({apply:true,saveCancelled:true});
    assert(!f.calls.some(c => ['spawn','execute'].includes(c[0])));
});

test('disabling an inactive pack preserves another display language', async () => {
    const f = await fixture({disabled:true,language:'ja'});
    await f.commands.get('example.test-pack.disable')();
    assert(!f.calls.some(c => ['language-request','spawn','execute'].includes(c[0])));
});

test('a configured pack does not replace a different language on normal startup', async () => {
    const f = await fixture({automatic:true,language:'ja'});
    assert(!f.calls.some(c => ['spawn','execute'].includes(c[0])));
});


test('non-CCS hosts cannot register handlers, write setup, or launch companions', async () => {
    for (const appName of ['Visual Studio Code','VSCodium','Cursor','Theia','Fake CCStudio IDE']) {
        const f=await fixture({appName,apply:true});
        assert.equal(f.commands.size,0);
        assert.deepEqual(f.calls,[]);
    }
    const f=await fixture({platform:'linux',apply:true});
    assert.equal(f.commands.size,0);
    assert.deepEqual(f.calls,[]);
});


test('the companion locale request suppresses restart until extension activation acknowledges it', async () => {
    const f=await fixture({managed:true,initializing:true,language:'ko',previousLanguage:'en'});
    assert(!f.calls.some(c=>['restart-request','spawn','execute','shortcut'].includes(c[0])));
});

test('setup in an empty window does not create a workspace or shortcut', async () => {
    const f = await fixture({apply:true,emptyWindow:true});
    assert.equal(f.config().workspace,undefined);
    assert.equal(f.config().shortcutName,undefined);
    assert.equal(f.config().configDir,'C:\\profile\\config');
    assert(f.calls.some(call=>call[0]==='spawn'));
});
