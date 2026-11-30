import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { parseArgs } from 'node:util';
import { applyOverlay, prepareLocale } from './overlay.mjs';
import { CdpPipe } from './pipe.mjs';
import { translateStaticUi } from './static-ui.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: {
    ccs: { type: 'string' }, workspace: { type: 'string' }, profile: { type: 'string' },
    'cache-root': { type: 'string' }, 'config-dir': { type: 'string' }, 'wait-pid': { type: 'string' }
} });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function alive(pid) {
    if (!Number.isInteger(pid) || pid < 1) return false;
    try { process.kill(pid, 0); return true; } catch (error) {
        if (error.code === 'ESRCH') return false;
        throw error;
    }
}
if (process.platform !== 'win32') throw new Error('The companion is validated on Windows only.');
if (!values.ccs) throw new Error('Specify --ccs C:\\ti\\ccs2110\\ccs\\theia\\ccstudio.exe');
const exe = path.resolve(values.ccs);
const lock = JSON.parse(await fs.readFile(path.join(root, 'sources.lock.json'), 'utf8'));
const hash = createHash('sha256');
for await (const chunk of createReadStream(path.join(path.dirname(exe), 'resources', 'app.asar'))) hash.update(chunk);
if (hash.digest('hex') !== lock.appAsarSha256) throw new Error('CCStudio does not match the validated baseline; start it normally to use the standard language pack.');
const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
const catalog = JSON.parse(await fs.readFile(path.join(root, 'translations', 'ccs-overlay.json'), 'utf8'));
if (catalog.locale !== pkg.contributes.localizations[0].languageId) throw new Error('Language mismatch.');
const profile = path.resolve(values.profile || path.join(process.env.LOCALAPPDATA, 'CCStudioLanguagePack', pkg.name));
const workspace = path.resolve(values.workspace || path.join(profile, 'workspace'));
const cache = path.resolve(values['cache-root'] || path.join(profile, 'cache'));
const config = path.resolve(values['config-dir'] || path.join(profile, 'config'));
if (values['wait-pid']) {
    const pid = Number(values['wait-pid']);
    if (!Number.isInteger(pid) || pid < 1) throw new Error('Invalid process ID');
    for (let i = 0; i < 120 && alive(pid); i++) await pause(500);
    if (alive(pid)) throw new Error('CCStudio is still open. Close it normally, then use the localized shortcut.');
    await pause(1000);
}
await fs.mkdir(profile, { recursive: true });
const guard = path.join(profile, '.launcher.lock');
try {
    const previous = Number(await fs.readFile(guard, 'utf8'));
    console.log('Waiting for previous companion:', previous, new Date().toISOString());
    if (values['wait-pid']) {
        // The backend can exit before the previous companion releases its pipe and lock.
        for (let i = 0; i < 40 && alive(previous); i++) {
            await pause(500);
            await fs.access(guard);
        }
    }
    if (alive(previous)) { console.log('The localization launcher is already running.'); process.exit(0); }
    await fs.unlink(guard);
} catch (error) { if (error.code !== 'ENOENT') throw error; }
const handle = await fs.open(guard, 'wx');
await handle.writeFile(String(process.pid));
await handle.close();
let child, pipe;
let stopping = false;
let disabled = false;
let interrupted = false;
async function writeStatus(state, detail = {}) {
    await fs.writeFile(path.join(profile, 'last-run.json'), JSON.stringify({ state, ccsPid: child?.pid, ...detail }, null, 2));
}
const sessions = new Map();
try {
    // The VSIX remains a user-installed extension in the active CCS profile.
    if (values.workspace) await fs.access(workspace);
    else await fs.mkdir(workspace, { recursive: true });
    const env = { ...process.env, THEIA_CACHE_ROOT_DIR: cache, THEIA_CONFIG_DIR: config,
        CCSTUDIO_LOC_MANAGED: '1', CCSTUDIO_LOC_ROOT: root };
    delete env.THEIA_PARENT_PID;
    delete env.ELECTRON_RUN_AS_NODE;
    child = spawn(exe, ['--remote-debugging-pipe', `--electronUserData=${path.join(cache, 'electron')}`,
        workspace], { env, stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] });
    child.stdout.pipe(process.stdout);
    child.stderr.pipe(process.stderr);
    pipe = new CdpPipe(child.stdio[4], child.stdio[3]);
    child.on('error', error => { console.error(error.message); stopping = true; });
    child.on('exit', () => { console.log('CCStudio exited:', child.pid, new Date().toISOString()); stopping = true; pipe.close(new Error('CCStudio exited')); });
    process.on('SIGINT', () => { interrupted = true; });
    process.on('SIGTERM', () => { interrupted = true; });
    console.log('CCStudio started:', child.pid, 'companion:', process.pid, new Date().toISOString());
    await writeStatus('starting');
    const deadline = Date.now() + 120000;
    let applied = false;
    let restored = false;
    while (!stopping) {
        disabled = interrupted;
        try {
            const setup = JSON.parse(await fs.readFile(path.join(profile, 'bootstrap.json'), 'utf8'));
            if (setup.enabled === false) disabled = true;
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (disabled) {
            if (!restored) {
                for (const session of sessions.values()) {
                    try { await pipe.call('Runtime.evaluate', { expression: 'window.__ccstudioLocOverlay?.restore()' }, session.sessionId); }
                    catch { /* A closed renderer has nothing left to restore. */ }
                    session.reported = false;
                }
                restored = true;
                await writeStatus('disabled');
            }
            await pause(1000);
            continue;
        }
        restored = false;
        let targets;
        try { targets = (await pipe.call('Target.getTargets')).targetInfos; }
        catch (error) { if (stopping || pipe.closed) break; throw error; }
        // Release the inspection connection after the final IDE window has closed.
        if (applied && !targets.some(t => t.type === 'page')) {
            await pipe.call('Browser.close').catch(() => {});
            break;
        }
        for (const target of targets.filter(t => t.type === 'page' && t.url.includes('/app.asar/lib/frontend/index.html'))) {
            let session = sessions.get(target.targetId);
            if (!session) {
                session = { ...(await pipe.call('Target.attachToTarget', { targetId: target.targetId, flatten: true })), selected: false };
                sessions.set(target.targetId, session);
            }
            const result = await pipe.call('Runtime.evaluate', {
                expression: `(() => {
                    const state=(${prepareLocale.toString()})(window,${JSON.stringify(catalog.locale)},${session.selected});
                    if(!state.ready) return state;
                    return (${applyOverlay.toString()})(window,${JSON.stringify(catalog)},${translateStaticUi.toString()});
                })()`, returnByValue: true, awaitPromise: true
            }, session.sessionId);
            if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
            const report = result.result?.value;
            if (report?.selected || report?.ready) session.selected = true;
            if (report?.ready) {
                applied = true;
                if (!session.reported) {
                    console.log('CCStudio localization:', JSON.stringify(report));
                    await writeStatus('applied', { report });
                }
                session.reported = true;
            }
        }
        if (!applied && Date.now() > deadline) throw new Error('Localization did not initialize within 120 seconds.');
        await pause(2000);
    }
} catch (error) {
    console.error('Localization disabled:', error.stack || error);
    await writeStatus('error', { message: error.message }).catch(() => {});
    if (child && !pipe?.closed) {
        for (const session of sessions.values()) {
            try { await pipe.call('Runtime.evaluate', { expression: 'window.__ccstudioLocOverlay?.restore()' }, session.sessionId); }
            catch { /* Preserve the IDE even when translation inspection fails. */ }
        }
        // Chromium can exit when its inspection pipe closes; keep it alive until the user closes CCS.
        while (child.exitCode === null && child.signalCode === null) await pause(1000);
    }
} finally {
    pipe?.close();
    await writeStatus('closed').catch(() => {});
    await fs.unlink(guard);
    console.log('Companion released:', process.pid, new Date().toISOString());
    for (const stream of child?.stdio || []) stream?.destroy();
    // A managed restart must originate outside the closing CCS process tree.
    const restartFile = path.join(profile, 'restart-request.json');
    try {
        const request = JSON.parse(await fs.readFile(restartFile, 'utf8'));
        await fs.unlink(restartFile);
        if (Date.now() - request.requestedAt < 60000) {
            for (let i = 0; i < 40 && child?.exitCode === null && child?.signalCode === null; i++) await pause(250);
            if (child?.exitCode === null && child?.signalCode === null) throw new Error('CCStudio did not finish closing; use the localized shortcut.');
            const next = spawn(process.execPath, [path.join(root, 'tools', 'bootstrap.cjs'), path.join(profile, 'bootstrap.json')],
                { detached: true, stdio: 'ignore', windowsHide: true });
            await new Promise((resolve, reject) => { next.once('spawn', resolve); next.once('error', reject); });
            next.unref();
        }
    } catch (error) { if (error.code !== 'ENOENT') console.error(error); }
    child?.unref();
}

