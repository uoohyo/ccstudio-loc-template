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
import sessionState from './session.cjs';
import { randomUUID } from 'node:crypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: {
    ccs: { type: 'string' }, workspace: { type: 'string' }, profile: { type: 'string' },
    'cache-root': { type: 'string' }, 'config-dir': { type: 'string' }, 'wait-pid': { type: 'string' }
} });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const { alive, readJson, writeJson } = sessionState;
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
const owner = sessionState.identity(pkg);
const profile = path.resolve(values.profile || path.join(process.env.LOCALAPPDATA, 'CCStudioLanguagePack', owner));
const workspace = values.workspace && path.resolve(values.workspace);
if (!values['cache-root'] || !values['config-dir']) throw new Error('The existing CCS configuration and cache directories are required.');
const cache = path.resolve(values['cache-root']);
const config = path.resolve(values['config-dir']);
if (values['wait-pid']) {
    const pid = Number(values['wait-pid']);
    if (!Number.isInteger(pid) || pid < 1) throw new Error('Invalid process ID');
    for (let i = 0; i < 16 && alive(pid); i++) await pause(500);
    if (alive(pid)) throw new Error('CCStudio is still open. Close it normally, then start CCS normally again.');
    await pause(1000);
}
await sessionState.ensureDirectory(profile);
const paths = sessionState.locations(process.env.LOCALAPPDATA, pkg, config, cache);
if (await sessionState.legacySession(paths.root, config)) throw new Error('Close the older companion session first.');
const guard = paths.guard;
const token = randomUUID();
const ownership = { owner, token, requestedLocale: catalog.locale, launcherPid: process.pid, profile, configDir: config, cacheRoot: cache };
if (values['wait-pid']) {
    for (let i = 0; i < 40 && await sessionState.liveSession(guard); i++) await pause(250);
}
await sessionState.acquire(guard, ownership);
try { await sessionState.acquire(paths.cacheGuard, ownership); }
catch (error) { await sessionState.release(guard, token); throw error; }
let child, pipe;
let stopping = false;
let disabled = false;
let interrupted = false;
let pendingRestart, restartBootstrap;
let pendingLocale, restartExpiresAt = 0;
let leaseSeen = false;
async function writeStatus(state, detail = {}) {
    await fs.writeFile(path.join(profile, 'last-run.json'), JSON.stringify({ state, ccsPid: child?.pid, ...detail }, null, 2));
}
const sessions = new Map();
async function cancelRestart(message) {
    const request = pendingRestart;
    pendingRestart = undefined;
    restartBootstrap = undefined;
    restartExpiresAt = 0;
    if (request?.sessionId && pipe && !pipe.closed) {
        await pipe.call('Runtime.evaluate', { expression: 'window.__ccstudioLocRestart?.restore?.()' }, request.sessionId).catch(() => {});
    }
    if (message) await writeStatus('restart-cancelled', { message });
}
try {
    const bootstrapFile = path.join(profile, 'bootstrap.json');
    const initialSetup = await readJson(bootstrapFile);
    if (initialSetup?.pendingLocale) {
        if (initialSetup.pendingLocale !== 'en') throw new Error('Unsupported display language request.');
        pendingLocale = initialSetup.pendingLocale;
        ownership.requestedLocale = pendingLocale;
        delete initialSetup.pendingLocale;
        await writeJson(bootstrapFile, initialSetup);
    }
    // The VSIX remains a user-installed extension in the active CCS profile.
    if (values.workspace) await fs.access(workspace);
    const env = { ...process.env, THEIA_CACHE_ROOT_DIR: cache, THEIA_CONFIG_DIR: config,
        CCSTUDIO_LOC_MANAGED: '1', CCSTUDIO_LOC_OWNER: owner, CCSTUDIO_LOC_SESSION: token };
    delete env.CCSTUDIO_LOC_ROOT;
    delete env.THEIA_PARENT_PID;
    delete env.ELECTRON_RUN_AS_NODE;
    child = spawn(exe, ['--remote-debugging-pipe', `--electronUserData=${path.join(cache, 'electron')}`,
        ...(workspace ? [workspace] : [])], { env, stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] });
    ownership.ccsPid = child.pid;
    await writeJson(guard, ownership);
    await writeJson(paths.cacheGuard, ownership);
    child.stdout.pipe(process.stdout);
    child.stderr.pipe(process.stderr);
    pipe = new CdpPipe(child.stdio[4], child.stdio[3]);
    pipe.onEvent = message => {
        if (message.method !== 'Runtime.bindingCalled' || message.params?.name !== '__ccstudioLocRestartDecision') return;
        try {
            const decision = JSON.parse(message.params.payload);
            const request = pendingRestart;
            if (!request || request.id !== decision.id || request.sessionId !== message.sessionId || typeof decision.allowed !== 'boolean') return;
            pendingRestart = undefined;
            if (decision.allowed) {
                restartBootstrap = { path: request.bootstrap, revision: request.revision };
                restartExpiresAt = Date.now() + 30000;
            } else {
                restartBootstrap = undefined;
                restartExpiresAt = 0;
                void writeStatus('restart-cancelled').catch(() => {});
            }
        } catch { /* Ignore malformed renderer events. */ }
    };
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
        const setup = await readJson(bootstrapFile);
        if (setup?.enabled === false) disabled = true;
        const lease = await readJson(path.join(profile, 'extension-active.json'));
        const currentLease = lease?.owner === owner && lease.token === token && lease.ccsPid === child.pid && Date.now() - lease.at < 30000;
        if (currentLease) {
            leaseSeen = true;
            if (!ownership.backendPid || (ownership.requestedLocale && lease.language === ownership.requestedLocale)) {
                if (lease.language === ownership.requestedLocale) ownership.requestedLocale = null;
                ownership.backendPid = lease.backendPid;
                await writeJson(guard, ownership);
                await writeJson(paths.cacheGuard, ownership);
            }
        }
        if (leaseSeen && !currentLease) disabled = true;
        if (currentLease && !lease.allowed) {
            disabled = true;
            if (setup?.enabled) await writeJson(bootstrapFile, { ...setup, revision: randomUUID(), enabled: false });
        }
        const languageFile = path.join(profile, 'language-request.json');
        const storedLanguageRequest = await readJson(languageFile);
        if (storedLanguageRequest) {
            await fs.rm(languageFile, { force: true });
            if (sessionState.validRequest(storedLanguageRequest, ownership, 30000)) {
                if (storedLanguageRequest.locale !== 'en') throw new Error('Unsupported display language request.');
                if (setup?.enabled === false) {
                    pendingLocale = storedLanguageRequest.locale;
                    ownership.requestedLocale = pendingLocale;
                    await writeJson(guard, ownership);
                    await writeJson(paths.cacheGuard, ownership);
                }
            }
        }
        if (setup?.enabled !== false) pendingLocale = undefined;
        const languageRequest = pendingLocale && { locale: pendingLocale };
        if (pendingRestart && !sessionState.validRequest(pendingRestart, ownership, 120000)) {
            await cancelRestart('The restart request expired.');
        }
        if (restartBootstrap && Date.now() > restartExpiresAt) {
            restartBootstrap = undefined;
            restartExpiresAt = 0;
            await writeStatus('restart-cancelled', { message: 'CCStudio did not close after the restart request.' });
        }
        const restartFile = path.join(profile, 'restart-request.json');
        const request = await readJson(restartFile);
        if (request) {
            await fs.rm(restartFile, { force: true });
            if (sessionState.validRequest(request, ownership, 10000) && !pendingRestart) {
                const next = await readJson(request.bootstrap);
                if (!next || sessionState.key(next.configDir) !== sessionState.key(config) || sessionState.key(next.cacheRoot) !== sessionState.key(cache)) throw new Error('Restart profile mismatch.');
                if (typeof request.revision === 'string' && next.revision === request.revision) pendingRestart = { ...request, id: randomUUID(), started: false };
                else await writeStatus('restart-cancelled', { message: 'The restart target changed.' });
            }
        }
        let targets;
        try { targets = (await pipe.call('Target.getTargets')).targetInfos; }
        catch (error) { if (stopping || pipe.closed) break; throw error; }
        const pages = targets.filter(t => t.type === 'page' && t.url.includes('/app.asar/lib/frontend/index.html'));
        if (pendingRestart && pages.length > 1) {
            await cancelRestart();
            await writeStatus('restart-blocked', { message: 'Close additional CCS windows before applying a language pack.' });
        }
        if (languageRequest && pages.length > 1) {
            await writeStatus('language-blocked', { message: 'Close additional CCS windows before changing the display language.' });
            await pause(1000);
            continue;
        }
        let languageHandled = false;
        for (const target of pages) {
            let session = sessions.get(target.targetId);
            if (!session) {
                session = { ...(await pipe.call('Target.attachToTarget', { targetId: target.targetId, flatten: true })), selected: applied };
                sessions.set(target.targetId, session);
            }
            if (pendingRestart) {
                const request = pendingRestart;
                const next = await readJson(request.bootstrap);
                if (next?.revision !== request.revision) { await cancelRestart('The restart target changed.'); continue; }
                if (request.started) continue;
                try {
                    if (!session.restartBinding) {
                        await pipe.call('Runtime.enable', {}, session.sessionId);
                        await pipe.call('Runtime.addBinding', { name: '__ccstudioLocRestartDecision' }, session.sessionId);
                        session.restartBinding = true;
                    }
                    request.started = true;
                    request.sessionId = session.sessionId;
                    const result = await pipe.call('Runtime.evaluate', { expression: `(() => {
                        const id=${JSON.stringify(request.id)}, t=window.theia;
                        if (!t?.container || typeof window.__ccstudioLocRestartDecision!=='function') return false;
                        const service=t.container.get(t['@theia/core/lib/browser/window/window-service'].WindowService);
                        const original=service.isSafeToShutDown;
                        const own=Object.prototype.hasOwnProperty.call(service,'isSafeToShutDown');
                        const state={id,decision:null,restore(){
                            if(service.isSafeToShutDown===wrapped) {
                                if(own) service.isSafeToShutDown=original; else delete service.isSafeToShutDown;
                            }
                            if(window.__ccstudioLocRestart===state) delete window.__ccstudioLocRestart;
                        }};
                        const wrapped=service.isSafeToShutDown=function(...args){
                            if(!state.decision) state.decision=Promise.resolve().then(()=>original.apply(this,args)).then(
                                allowed=>{try{window.__ccstudioLocRestartDecision(JSON.stringify({id,allowed:!!allowed}));}catch{} return allowed;},
                                error=>{try{window.__ccstudioLocRestartDecision(JSON.stringify({id,allowed:false}));}catch{} throw error;}
                            ).finally(()=>state.restore());
                            return state.decision;
                        };
                        window.__ccstudioLocRestart=state;
                        window.close();
                        return true;
                    })()`, returnByValue: true }, session.sessionId);
                    if (result.exceptionDetails) {
                        await cancelRestart('CCStudio shutdown confirmation is unavailable: ' + (result.exceptionDetails.exception?.description || result.exceptionDetails.text));
                    } else if (!result.result?.value && pendingRestart === request) {
                        request.started = false;
                        request.sessionId = undefined;
                    }
                } catch (error) {
                    if (!pipe.closed) await cancelRestart(error.message);
                }
                continue;
            }
            if (!currentLease && !disabled) {
                if (Date.now() > deadline) throw new Error('The owning language extension did not activate; the IDE remains open.');
                continue;
            }
            if (disabled && !languageRequest) {
                try { await pipe.call('Runtime.evaluate', { expression: 'window.__ccstudioLocOverlay?.restore()' }, session.sessionId); }
                catch { /* The renderer may be reloading. */ }
                session.lastReport = undefined;
                if (!restored) { await writeStatus('disabled'); restored = true; }
                continue;
            }
            restored = false;
            const result = await pipe.call('Runtime.evaluate', {
                expression: `(() => {
                    const requestedLocale=${JSON.stringify(languageRequest?.locale || null)};
                    if(requestedLocale) {
                        window.__ccstudioLocOverlay?.restore();
                        return (${prepareLocale.toString()})(window,requestedLocale,false);
                    }
                    const state=(${prepareLocale.toString()})(window,${JSON.stringify(catalog.locale)},${session.selected});
                    if(state.languageChanged) {
                        window.__ccstudioLocOverlay?.restore();
                        return state;
                    }
                    if(!state.ready) return state;
                    return (${applyOverlay.toString()})(window,${JSON.stringify(catalog)},${translateStaticUi.toString()});
                })()`, returnByValue: true, awaitPromise: true
            }, session.sessionId);
            if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
            const report = result.result?.value;
            if (languageRequest) {
                if (report?.selected || report?.ready) {
                    languageHandled = true;
                }
                continue;
            }
            if (report?.languageChanged) {
                if (setup) await writeJson(bootstrapFile, { ...setup, revision: randomUUID(), enabled: false });
                disabled = true;
                await writeStatus('disabled');
                continue;
            }
            if (report?.selected || report?.ready) session.selected = true;
            if (report?.ready) {
                applied = true;
                const snapshot = JSON.stringify(report);
                if (session.lastReport !== snapshot) {
                    console.log('CCStudio localization:', JSON.stringify(report));
                    await writeStatus('applied', { report });
                    session.lastReport = snapshot;
                }
            }
        }
        if (languageHandled) {
            pendingLocale = undefined;
            await writeStatus('disabled');
        }
        if (!applied && !disabled && !pendingRestart && Date.now() > deadline) throw new Error('Localization did not initialize within 120 seconds.');
        await pause(pendingRestart ? 250 : 1000);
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
    // The inspection pipe can close before Electron reports process exit.
    await sessionState.waitForExit(child);
    pipe?.close();
    await writeStatus('closed').catch(() => {});
    await sessionState.release(guard, token);
    await sessionState.release(paths.cacheGuard, token);
    console.log('Companion released:', process.pid, new Date().toISOString());
    for (const stream of child?.stdio || []) stream?.destroy();
    // Only a confirmed native shutdown can authorize the replacement session.
    if (restartBootstrap && Date.now() <= restartExpiresAt && child?.exitCode !== null) {
        try {
            const nextConfig = await readJson(restartBootstrap.path);
            if (nextConfig?.revision !== restartBootstrap.revision) throw new Error('The confirmed restart target changed; start CCS normally.');
            const next = spawn(process.execPath, [path.join(nextConfig.extensionRoot, 'tools', 'bootstrap.cjs'), restartBootstrap.path],
                { detached: true, stdio: 'ignore', windowsHide: true });
            await new Promise((resolve, reject) => { next.once('spawn', resolve); next.once('error', reject); });
            next.unref();
        } catch (error) { console.error(error); }
    }
    child?.unref();
}

