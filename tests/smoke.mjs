import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { CdpPipe } from '../tools/pipe.mjs';
import { prepareLocale, applyOverlay } from '../tools/overlay.mjs';
import { translateStaticUi } from '../tools/static-ui.mjs';
import bootstrap from '../tools/bootstrap.cjs';

const [exe, vsix, profile] = process.argv.slice(2);
assert(exe && vsix && profile, 'Usage: node tests/smoke.mjs <ccstudio.exe> <package.vsix> <new-profile>');
assert.equal(process.platform, 'win32');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(await fs.readFile(path.join(root, 'translations/ccs-overlay.json'), 'utf8'));
const lock = JSON.parse(await fs.readFile(path.join(root, 'sources.lock.json'), 'utf8'));
await bootstrap.verifyInstallation(exe, lock.appAsarSha256);
await fs.mkdir(profile); // Refuse to reuse a profile or touch an existing workspace.
await fs.mkdir(path.join(profile, 'plugins'));
await fs.mkdir(path.join(profile, 'workspace'));
const localApp = path.join(profile, 'localapp');
const storage = path.join(localApp, 'CCStudioLanguagePack', JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).name);
await fs.mkdir(storage, { recursive: true });
await fs.writeFile(path.join(storage, '.launcher.lock'), String(process.pid));

const env = { ...process.env, LOCALAPPDATA: localApp, THEIA_CONFIG_DIR: path.join(profile, 'config'),
    THEIA_CACHE_ROOT_DIR: path.join(profile, 'cache'), CCSTUDIO_LOC_MANAGED: '1' };
delete env.THEIA_PARENT_PID;
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(exe, ['--remote-debugging-pipe', `--electronUserData=${path.join(profile, 'cache/electron')}`,
    `--plugins=local-dir:${path.join(profile, 'plugins')}`, path.join(profile, 'workspace')],
    { env, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
const pipe = new CdpPipe(child.stdio[4], child.stdio[3]);
let stderr = '';
child.stderr.on('data', data => { stderr = (stderr + data).slice(-8000); });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let sessionId;
async function evaluate(expression) {
    const result = await pipe.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result?.value;
}
try {
    let selected = false, ready = false, installed = false;
    for (let i = 0; i < 120; i++) {
        if (!sessionId) {
            const target = (await pipe.call('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url.includes('/app.asar/lib/frontend/index.html'));
            if (target) sessionId = (await pipe.call('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
        }
        if (sessionId) {
            if (!installed) {
                const canInstall = await evaluate(`(() => {
                    const t=window.theia, key=t?.['@theia/core/lib/browser/frontend-application-state']?.FrontendApplicationStateService;
                    return !!key && !!t.container && t.container.get(key).state==='ready';
                })()`);
                if (!canInstall) { await pause(1000); continue; }
                await evaluate(`window.theia.container.get(window.theia['@theia/core/lib/common/command'].CommandRegistry).executeCommand('workbench.extensions.command.installFromVSIX', {scheme:'file',authority:'',query:'',fragment:'',path:${JSON.stringify(decodeURIComponent(pathToFileURL(vsix).pathname))}}).then(()=>true)`);
                installed = true;
            }
            const result = await evaluate(`(${prepareLocale.toString()})(window,${JSON.stringify(catalog.locale)},${selected})`);
            if (result.selected) selected = true;
            if (result.ready) { ready = true; break; }
        }
        await pause(1000);
    }
    assert(ready, 'CCStudio did not reach the localized ready state');
    await evaluate(`(() => {
        const no=[...document.querySelectorAll('button')].find(b=>/아니요|No, I don.t trust/.test(b.innerText));
        no?.click();
        return true;
    })()`);
    await pause(1000);
    const applied = await evaluate(`(() => {
        const t=window.theia,r=t.container.get(t['@theia/core/lib/common/command'].CommandRegistry);
        const before=Object.fromEntries(Object.keys(${JSON.stringify(catalog.commands)}).map(id=>[id,r.getAllHandlers(id)]));
        const report=(${applyOverlay.toString()})(window,${JSON.stringify(catalog)},${translateStaticUi.toString()});
        window.__locHandlersUnchanged=Object.entries(before).every(([id,old])=>{
            const now=r.getAllHandlers(id);return old.length===now.length&&old.every((h,i)=>h===now[i]);
        });
        return report;
    })()`);
    console.log('applied', JSON.stringify(applied));
    assert.equal(applied.ready, true);
    assert.deepEqual(applied.mismatches, []);
    await pause(1000);
    const checks = await evaluate(`(() => {
        const t=window.theia,r=t.container.get(t['@theia/core/lib/common/command'].CommandRegistry);
        const m=t.container.get(t['@theia/core/lib/common/menu'].MenuModelRegistry);
        const ids=['ccs.debug.project','ccs.buildProjects','ccs.debug.restoreDebugState','ccs.debug.openTargetConfigView'];
        const handlersUnchanged=window.__locHandlersUnchanged;
        return {locale:t['@theia/core/lib/common/nls'].nls.locale,handlersUnchanged,
            commands:Object.fromEntries(ids.map(id=>[id,r.getCommand(id)?.label])),
            menus:m.getMenu(['menubar']).children.map(n=>n.label),
            visibleMenus:[...document.querySelectorAll('.lm-MenuBar-itemLabel, .p-MenuBar-itemLabel')].map(n=>n.textContent),
            startText:document.querySelector('#ccs-gs-common-actions')?.textContent,
            extensionCommand:!!r.getCommand('ccstudioLoc.status')};
    })()`);
    console.log('checks', JSON.stringify(checks));
    assert.equal(checks.locale, catalog.locale);
    assert.equal(checks.handlersUnchanged, true);
    assert.equal(checks.extensionCommand, true);
    assert.equal(checks.commands['ccs.debug.project'], catalog.commands['ccs.debug.project'].target);
    assert.equal(checks.commands['ccs.buildProjects'], catalog.commands['ccs.buildProjects'].target);
    for (const label of [...Object.values(catalog.submenus).map(e => e.target), ...(catalog.locale === 'ko' ? ['파일','편집','터미널'] : [])]) { assert(checks.menus.includes(label), label); assert(checks.visibleMenus.includes(label), 'Visible '+label); }
    assert(checks.startText.includes(catalog.ui['getting-started'].messages['Common actions']));
    const domCheck = await evaluate(`(() => {
        const doc=new DOMParser().parseFromString('<body><section id="safe"><label>Common actions</label><div class="monaco-editor">Common actions</div><textarea>Common actions</textarea></section><div id="outside">Common actions</div></body>','text/html');
        const before=doc.body.innerHTML;
        const controller=(${translateStaticUi.toString()})({document:doc,MutationObserver}, {test:{selector:'#safe',messages:{'Common actions':'검증 번역'}}});
        const result=doc.querySelector('label').textContent==='검증 번역' && doc.querySelector('.monaco-editor').textContent==='Common actions' && doc.querySelector('textarea').textContent==='Common actions' && doc.querySelector('#outside').textContent==='Common actions';
        controller.restore();
        return {protectedContent:result,restored:doc.body.innerHTML===before};
    })()`);
    assert.deepEqual(domCheck, { protectedContent: true, restored: true });
    await fs.writeFile(path.join(profile, 'verification.json'), JSON.stringify({ applied, checks, domCheck }, null, 2));
    const screenshot = await pipe.call('Page.captureScreenshot', {}, sessionId);
    await fs.writeFile(path.join(profile, 'korean-ui.png'), Buffer.from(screenshot.data, 'base64'));
    await evaluate('window.__ccstudioLocOverlay.restore(); true');
    const restored = await evaluate(`window.theia.container.get(window.theia['@theia/core/lib/common/command'].CommandRegistry).getCommand('ccs.debug.project').label`);
    assert.equal(restored, catalog.commands['ccs.debug.project'].source);
    console.log(JSON.stringify({ status: 'passed', applied, checks, domCheck, restored }));
    await evaluate(`window.theia.container.get(window.theia['@theia/core/lib/common/command'].CommandRegistry).executeCommand('ccs.exit'); true`).catch(() => {});
    for (let i = 0; i < 20 && child.exitCode === null; i++) await pause(500);
} catch (error) {
    console.error(stderr);
    throw error;
} finally {
    pipe.close();
    for (const stream of child.stdio) stream?.destroy();
    if (child.exitCode === null) child.kill(); // Only the fresh, empty profile created by this test.
}
