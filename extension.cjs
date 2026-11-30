const vscode = require('vscode');
const ui = require('./translations/extension-ui.json');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { findInstallation, verifyInstallation, prepare } = require('./tools/bootstrap.cjs');

exports.activate = async context => {
    const pkg = context.extension.packageJSON;
    const output = vscode.window.createOutputChannel(pkg.displayName);
    context.subscriptions.push(output);
    const storage = path.join(process.env.LOCALAPPDATA || context.globalStorageUri.fsPath, 'CCStudioLanguagePack', pkg.name);
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // Native CCS relaunch can inherit the marker after its companion has exited.
    let managed = false;
    if (process.env.CCSTUDIO_LOC_MANAGED === '1') {
        try {
            const companionPid = Number(await fs.readFile(path.join(storage, '.launcher.lock'), 'utf8'));
            if (Number.isInteger(companionPid) && companionPid > 0) {
                process.kill(companionPid, 0);
                managed = true;
            }
        } catch (error) {
            if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error;
        }
    }
    let restarting = false;
    const globalStorage = path.dirname(context.globalStorageUri.fsPath);
    const configDir = process.env.THEIA_CONFIG_DIR || (path.basename(globalStorage) === 'globalStorage' ? path.dirname(globalStorage) : undefined);
    function workspace() {
        return vscode.workspace.workspaceFile?.fsPath || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || path.join(storage, 'workspace');
    }
    async function configuration() {
        const ccs = await findInstallation(vscode.env.appRoot, process.execPath);
        const lock = JSON.parse(await fs.readFile(path.join(context.extensionPath, 'sources.lock.json'), 'utf8'));
        await verifyInstallation(ccs, lock.appAsarSha256);
        if (!configDir) throw new Error('CCStudio did not expose its active configuration directory.');
        const node = path.resolve(path.dirname(ccs), '..', 'tools', 'node', 'node.exe');
        await fs.access(node);
        return { enabled: true, extensionRoot: process.env.CCSTUDIO_LOC_ROOT || context.extensionPath,
            ccs, node, workspace: workspace(), profile: storage, configDir,
            cacheRoot: process.env.THEIA_CACHE_ROOT_DIR || path.dirname(configDir) };
    }
    async function restart() {
        if (restarting) return;
        const pid = Number(process.env.THEIA_PARENT_PID);
        if (!Number.isInteger(pid) || pid < 1) throw new Error('CCStudio parent process could not be identified; use the localized desktop shortcut after closing CCS.');
        restarting = true;
        if (managed) {
            await fs.writeFile(path.join(storage, 'restart-request.json'), JSON.stringify({ requestedAt: Date.now() }));
            try { await vscode.commands.executeCommand('ccs.exit'); }
            finally { restarting = false; }
            return;
        }
        const config = JSON.parse(await fs.readFile(path.join(storage, 'bootstrap.json'), 'utf8'));
        const child = spawn(config.node, [path.join(context.extensionPath, 'tools', 'bootstrap.cjs'),
            path.join(storage, 'bootstrap.json'), String(pid)], { detached: true, stdio: 'ignore', windowsHide: true });
        await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
        child.unref();
        try { await vscode.commands.executeCommand('ccs.exit'); }
        finally { restarting = false; }
    }
    async function prepareAutomatic() {
        const config = await configuration();
        await prepare(storage, config);
        await promisify(execFile)(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
            path.join(context.extensionPath, 'tools', 'shortcut.ps1'), '-Storage', storage], { windowsHide: true });
    }
    async function enable() {
        await prepareAutomatic();
        await restart();
    }
    async function disable() {
        try {
            const filename = path.join(storage, 'bootstrap.json');
            const config = JSON.parse(await fs.readFile(filename, 'utf8'));
            config.enabled = false;
            await fs.writeFile(filename, JSON.stringify(config, null, 2));
            await promisify(execFile)(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
                path.join(context.extensionPath, 'tools', 'shortcut.ps1'), '-Storage', storage, '-Remove'], { windowsHide: true });
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
        vscode.window.showInformationMessage(ui.disabled);
    }
    const guarded = fn => async () => {
        try { await fn(); } catch (error) {
            output.appendLine(error.stack || String(error));
            vscode.window.showErrorMessage(ui.errorPrefix + error.message);
        }
    };
    context.subscriptions.push(
        vscode.commands.registerCommand('ccstudioLoc.enable', guarded(enable)),
        vscode.commands.registerCommand('ccstudioLoc.disable', guarded(disable)),
        vscode.commands.registerCommand('ccstudioLoc.status', guarded(async () => {
            let status;
            try { status = JSON.parse(await fs.readFile(path.join(storage, 'last-run.json'), 'utf8')); }
            catch (error) { if (error.code !== 'ENOENT') throw error; }
            vscode.window.showInformationMessage(managed && status?.state === 'applied' ? ui.statusManaged : ui.statusStandard);
        }))
    );
    if (process.platform !== 'win32' || !/CCStudio|Code Composer/i.test(vscode.env.appName)) return;
    if (managed) {
        // CCS relaunch drops the private pipe handles; route it through the companion.
        context.subscriptions.push(vscode.commands.registerCommand('ccs.relaunch', guarded(async () => {
            const config = await configuration();
            config.enabled = JSON.parse(await fs.readFile(path.join(storage, 'bootstrap.json'), 'utf8')).enabled;
            await prepare(storage, config);
            await restart();
        })));
        return;
    }
    let setup;
    try { setup = JSON.parse(await fs.readFile(path.join(storage, 'bootstrap.json'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') output.appendLine(error.message); }
    if (setup?.enabled && configDir && path.resolve(setup.configDir).toLowerCase() === path.resolve(configDir).toLowerCase()) {
        await guarded(async () => { await prepare(storage, await configuration()); await restart(); })();
    } else if (!setup && !context.globalState.get('setupOffered')) {
        await context.globalState.update('setupOffered', true);
        await guarded(async () => {
            await prepareAutomatic();
            context.subscriptions.push(vscode.commands.registerCommand('ccs.relaunch', guarded(restart)));
        })();
    }
};
