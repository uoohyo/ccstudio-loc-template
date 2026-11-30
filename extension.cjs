const vscode = require('vscode');
const ui = require('./translations/extension-ui.json');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { promisify } = require('node:util');
const { findInstallation, verifyInstallation, prepare } = require('./tools/bootstrap.cjs');
const sessions = require('./tools/session.cjs');

exports.activate = async context => {
    if (process.platform !== 'win32' || !/^(CCStudio IDE|Code Composer Studio)$/i.test(vscode.env.appName)) return;
    const pkg = context.extension.packageJSON;
    const owner = sessions.identity(pkg);
    const localization = pkg.contributes.localizations[0];
    const locale = localization.languageId;
    const output = vscode.window.createOutputChannel(pkg.displayName);
    context.subscriptions.push(output);
    const globalStorage = path.dirname(context.globalStorageUri.fsPath);
    const configDir = process.env.THEIA_CONFIG_DIR || (path.basename(globalStorage) === 'globalStorage' ? path.dirname(globalStorage) : undefined);
    const cacheRoot = process.env.THEIA_CACHE_ROOT_DIR || (configDir && path.dirname(configDir));
    if (!configDir || !cacheRoot) { output.appendLine('CCStudio configuration directory is unavailable.'); return; }
    const { root, storage, guard, cacheGuard } = sessions.locations(process.env.LOCALAPPDATA || globalStorage, pkg, configDir, cacheRoot);
    const filename = path.join(storage, 'bootstrap.json');
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const parentPid = Number(process.env.THEIA_PARENT_PID);
    const active = await sessions.liveSession(guard);
    const managed = sessions.owns(active, owner, process.env);
    const inSession = !!active && (!active.backendPid || active.backendPid === parentPid) && active.token === process.env.CCSTUDIO_LOC_SESSION;
    let restarting = false;
    let operation = Promise.resolve();
    const mutate = fn => {
        const next = operation.then(fn, fn);
        operation = next.catch(() => {});
        return next;
    };
    const duplicatePacks = () => sessions.conflicts(vscode.extensions.all, owner, localization);
    function checkConflicts() {
        const duplicates = duplicatePacks();
        if (duplicates.length) throw new Error(`Multiple packs provide ${locale}: ${[owner, ...duplicates].join(', ')}. Disable the duplicate packs or use separate CCS profiles.`);
    }
    function workspace() {
        return vscode.workspace.workspaceFile?.fsPath || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || path.join(storage, 'workspace');
    }
    async function configuration() {
        checkConflicts();
        const ccs = await findInstallation(vscode.env.appRoot, process.execPath);
        const lock = await sessions.readJson(path.join(context.extensionPath, 'sources.lock.json'));
        await verifyInstallation(ccs, lock.appAsarSha256);
        const node = path.resolve(path.dirname(ccs), '..', 'tools', 'node', 'node.exe');
        await fs.access(node);
        return { owner, locale, revision: randomUUID(), enabled: true, extensionRoot: context.extensionPath,
            ccs, node, workspace: workspace(), profile: storage, configDir, cacheRoot, guard,
            shortcutName: `CCStudio IDE (${locale} - ${owner} - ${sessions.key(configDir).slice(0, 8)}).lnk` };
    }
    async function preflight() {
        const legacy = await sessions.legacySession(root, configDir);
        if (legacy) throw new Error('An older language companion is running. Close CCS normally, start CCS again, then apply this language pack.');
        const current = await sessions.liveSession(guard) || await sessions.liveSession(cacheGuard);
        if (current && (!inSession || current.token !== active.token)) throw new Error(`Another CCS session is using this profile (${current.owner}). Close it before applying this language pack.`);
    }
    async function restart() {
        if (restarting) return;
        if (!Number.isInteger(parentPid) || parentPid < 1) throw new Error('CCStudio parent process could not be identified; close CCS and use the localized shortcut.');
        await preflight();
        restarting = true;
        try {
            if (inSession) {
                const config = await sessions.readJson(filename);
                await sessions.writeJson(path.join(active.profile, 'restart-request.json'), {
                    token: active.token, ccsPid: active.ccsPid, revision: config.revision,
                    requestedAt: Date.now(), bootstrap: filename
                });
                return;
            }
            // A cancelled Save All must not leave a waiting launcher behind.
            if (!await vscode.workspace.saveAll()) return;
            const config = await sessions.readJson(filename);
            const child = spawn(config.node, [path.join(context.extensionPath, 'tools', 'bootstrap.cjs'), filename, String(parentPid)],
                { detached: true, stdio: 'ignore', windowsHide: true });
            await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
            child.unref();
            await vscode.commands.executeCommand('ccs.exit');
        } finally { restarting = false; }
    }
    async function shortcut(remove = false) {
        await promisify(execFile)(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
            path.join(context.extensionPath, 'tools', 'shortcut.ps1'), '-Storage', storage, ...(remove ? ['-Remove'] : [])], { windowsHide: true });
    }
    async function applyAndRestart() {
        await preflight();
        const config = await configuration();
        const previous = await sessions.readJson(filename);
        await prepare(storage, { ...config, enabled: false });
        try { await shortcut(); }
        catch (error) { await sessions.writeJson(filename, previous || { ...config, enabled: false }); throw error; }
        await fs.rm(path.join(storage, 'language-request.json'), { force: true });
        await sessions.writeJson(filename, config);
        await restart();
    }
    async function enable() {
        checkConflicts();
        const choice = await vscode.window.showInformationMessage(`${pkg.displayName}: ${ui.setup}`, ui.apply, ui.later);
        if (choice === ui.apply) await mutate(applyAndRestart);
    }
    async function disable(preserveDisplayLanguage = false) {
        // Disabling an inactive pack must not override another pack's display language.
        const switchToEnglish = !preserveDisplayLanguage && vscode.env.language === locale;
        if (switchToEnglish && !managed) {
            const choice = await vscode.window.showInformationMessage(ui.disableSetup, ui.apply, ui.later);
            if (choice !== ui.apply) return;
        }
        await mutate(async () => {
            if (switchToEnglish && !managed) await preflight();
            let config = await sessions.readJson(filename);
            if (!config && switchToEnglish) { config = await configuration(); await prepare(storage, config); }
            if (config) {
                config.enabled = false;
                config.revision = randomUUID();
                if (switchToEnglish && !managed) config.pendingLocale = 'en';
                await sessions.writeJson(filename, config);
                if (inSession) await fs.rm(path.join(active.profile, 'restart-request.json'), { force: true });
                try { await shortcut(true); } catch (error) { output.appendLine(error.message); }
                if (switchToEnglish) {
                    if (managed) await sessions.writeJson(path.join(storage, 'language-request.json'), {
                        locale: 'en', token: active.token, ccsPid: active.ccsPid, requestedAt: Date.now()
                    });
                    if (!managed) await restart();
                }
            }
        });
        void vscode.window.showInformationMessage(ui.disabled);
    }
    const guarded = fn => async (...args) => {
        try { await fn(...args); } catch (error) {
            output.appendLine(error.stack || String(error));
            void vscode.window.showErrorMessage(ui.errorPrefix + error.message);
        }
    };
    context.subscriptions.push(
        vscode.commands.registerCommand(`${owner}.enable`, guarded(enable)),
        vscode.commands.registerCommand(`${owner}.disable`, guarded(disable)),
        vscode.commands.registerCommand(`${owner}.status`, guarded(async () => {
            const status = await sessions.readJson(path.join(storage, 'last-run.json'));
            void vscode.window.showInformationMessage(`${pkg.displayName} (${owner}): ${managed && status?.state === 'applied' ? ui.statusManaged : ui.statusStandard}`);
        }))
    );
    const language = vscode.env.language;
    const previousLanguage = context.globalState.get('displayLanguage');
    const selectedPackLanguage = previousLanguage && previousLanguage !== language && language === locale && !(managed && active.requestedLocale === language);
    await context.globalState.update('displayLanguage', language);
    let setup = await sessions.readJson(filename);
    // Import only this publisher's matching legacy profile after its companion has stopped.
    if (!setup && !await sessions.legacySession(root, configDir)) {
        const legacyFile = path.join(root, pkg.name, 'bootstrap.json');
        const legacy = await sessions.readJson(legacyFile);
        if (legacy?.configDir && sessions.key(legacy.configDir) === sessions.key(configDir)) {
            const oldPkg = await sessions.readJson(path.join(legacy.extensionRoot, 'package.json'));
            if (oldPkg && sessions.identity(oldPkg) === owner) {
                setup = { ...await configuration(), enabled: legacy.enabled };
                await prepare(storage, setup);
                await sessions.writeJson(legacyFile, { ...legacy, enabled: false });
            }
        }
    }
    if (managed) {
        if (setup && setup.extensionRoot !== context.extensionPath) await prepare(storage, { ...setup, extensionRoot: context.extensionPath });
        let writing = false;
        const heartbeat = async () => {
            if (writing) return;
            writing = true;
            try { await sessions.writeJson(path.join(storage, 'extension-active.json'), {
                owner, token: active.token, ccsPid: active.ccsPid, backendPid: parentPid, language: vscode.env.language, at: Date.now(), allowed: duplicatePacks().length === 0
            }); } finally { writing = false; }
        };
        await heartbeat();
        const timer = setInterval(() => void heartbeat().catch(error => output.appendLine(error.message)), 2000);
        context.subscriptions.push({ dispose: () => clearInterval(timer) });
        // Only the exact owner of this CCS process can replace native relaunch.
        context.subscriptions.push(vscode.commands.registerCommand('ccs.relaunch', guarded(async () => {
            await mutate(async () => {
                const config = await configuration();
                config.enabled = (await sessions.readJson(filename))?.enabled !== false;
                await prepare(storage, config);
                await restart();
            });
        })));
        if (duplicatePacks().length) { await guarded(checkConflicts)(); return; }
        if (setup?.enabled !== false && !selectedPackLanguage) return;
    }
    if (selectedPackLanguage) {
        // CCS already confirmed this display-language change before reloading the renderer.
        await guarded(() => mutate(applyAndRestart))();
    } else if (setup?.enabled && language === locale && !inSession) {
        await guarded(() => mutate(async () => { await preflight(); await prepare(storage, await configuration()); await restart(); }))();
    } else if (!setup && !context.globalState.get('setupOffered') &&
        (language === locale || (language === 'en' && !vscode.extensions.all.some(e => e.id.toLowerCase() !== owner && e.packageJSON?.contributes?.localizations?.length)))) {
        await context.globalState.update('setupOffered', true);
        void guarded(enable)();
    }
};
