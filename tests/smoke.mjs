import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { CdpPipe } from '../tools/pipe.mjs';
import { prepareLocale, applyOverlay } from '../tools/overlay.mjs';
import { translateStaticUi } from '../tools/static-ui.mjs';
import { checkLateDialogScope } from './static-ui.browser.mjs';
import bootstrap from '../tools/bootstrap.cjs';
import sessionState from '../tools/session.cjs';
import { isolatedMcpSettings } from './profile-settings.mjs';
import { surveyUi } from './ui-survey.mjs';
import { checkMetadataUi } from './metadata-ui.mjs';

const [exe, vsix, profile, survey] = process.argv.slice(2);
assert(exe && vsix && profile, 'Usage: node tests/smoke.mjs <ccstudio.exe> <package.vsix> <new-profile>');
assert.equal(process.platform, 'win32');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(await fs.readFile(path.join(root, 'translations/ccs-overlay.json'), 'utf8'));
const lock = JSON.parse(await fs.readFile(path.join(root, 'sources.lock.json'), 'utf8'));
await bootstrap.verifyInstallation(exe, lock.appAsarSha256);
await fs.mkdir(profile); // Refuse to reuse a profile or touch an existing workspace.
await fs.mkdir(path.join(profile, 'plugins'));
await fs.mkdir(path.join(profile, 'workspace'));
await fs.mkdir(path.join(profile, 'config'));
await fs.writeFile(path.join(profile, 'config', 'settings.json'), JSON.stringify(await isolatedMcpSettings()));
const localApp = path.join(profile, 'localapp');
const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'),'utf8'));
const owner=sessionState.identity(pkg);
const locations=sessionState.locations(localApp,pkg,path.join(profile,'config'),path.join(profile,'cache'));
const storage=locations.storage;
await sessionState.ensureDirectory(storage);


const env = { ...process.env, LOCALAPPDATA: localApp, THEIA_CONFIG_DIR: path.join(profile, 'config'),
    THEIA_CACHE_ROOT_DIR: path.join(profile, 'cache'), CCSTUDIO_LOC_MANAGED: '1', CCSTUDIO_LOC_OWNER:owner,CCSTUDIO_LOC_SESSION:'smoke-test' };
delete env.THEIA_PARENT_PID;
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(exe, ['--remote-debugging-pipe', `--electronUserData=${path.join(profile, 'cache/electron')}`,
    `--plugins=local-dir:${path.join(profile, 'plugins')}`, path.join(profile, 'workspace')],
    { env, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
await sessionState.writeJson(locations.guard,{owner,token:'smoke-test',requestedLocale:catalog.locale,launcherPid:process.pid,ccsPid:child.pid,profile:storage});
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
            extensionCommand:!!r.getCommand(${JSON.stringify(owner+'.status')})};
    })()`);
    const inventory = await evaluate(`(() => {
        const t=window.theia,r=t.container.get(t['@theia/core/lib/common/command'].CommandRegistry);
        const m=t.container.get(t['@theia/core/lib/common/menu'].MenuModelRegistry), items=[];
        function walk(node,p) { if(node.label) items.push({path:p.join('/'),label:node.label,command:node.action?.commandId,explicitLabel:node.action?.label});for(const c of node.children||[])walk(c,[...p,c.id]); }
        walk(m.getMenu([]),[]);
        const shell=t.container.get(t['@theia/core/lib/browser/shell/application-shell'].ApplicationShell);
        const toolbar=t.container.get(t['@theia/core/lib/browser/shell/tab-bar-toolbar/tab-bar-toolbar-registry'].TabBarToolbarRegistry);
        return {menus:items,commands:r.commands.filter(c=>c.label).map(c=>({id:c.id,label:c.label,category:c.category})),
            toolbars:[...toolbar.items.values()].map(item=>({id:item.id,command:item.action?.command,tooltip:item.action?.tooltip})),
            widgets:shell.widgets.map(w=>({id:w.id,label:w.title?.label,caption:w.title?.caption})),
            leftWidgets:shell.getWidgets('left').map(w=>({id:w.id,label:w.title?.label,caption:w.title?.caption})),text:document.body.innerText};
    })()`);
    await fs.writeFile(path.join(profile,'ui-inventory.json'),JSON.stringify(inventory,null,2));
    const leftIcons=await evaluate(`Array.from(document.querySelectorAll('[id^="shell-tab-"], [title], [aria-label]')).filter(e=>{const b=e.getBoundingClientRect();return b.width>0&&b.height>0&&b.x>=0&&b.x<65&&b.width<80;}).map(e=>{const b=e.getBoundingClientRect();return{id:e.id,className:e.className,title:e.getAttribute('title'),ariaLabel:e.getAttribute('aria-label'),text:e.textContent,x:b.x+b.width/2,y:b.y+b.height/2};})`);
    const hoverChecks=[];
    for(const icon of leftIcons.filter(e=>e.id.startsWith('shell-tab-')&&!e.id.endsWith('-hidden'))) {
        let tooltip='';
        for(let attempt=0;attempt<4&&!tooltip;attempt++) {
            await pipe.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:400,y:400},sessionId);
            await pause(200);
            await pipe.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:icon.x,y:icon.y},sessionId);
            await pause(1200);
            tooltip=await evaluate(`Array.from(document.querySelectorAll('[role="tooltip"], .monaco-hover, .theia-hover')).filter(e=>e.getBoundingClientRect().width>0).map(e=>e.textContent.trim()).join(' | ')`);
        }
        hoverChecks.push({...icon,tooltip});
    }
    for(const icon of hoverChecks) {
        const entry=catalog.widgets?.[icon.id.replace('shell-tab-', '')];
        if(entry) assert.ok(icon.tooltip.includes(entry.target), `Activity-bar hover: ${icon.id}: ${icon.tooltip}`);
    }
    if(catalog.locale==='ko') assert.ok(checks.visibleMenus.every(label=>!/[（(][A-Z][)）]/.test(label)));
    await fs.writeFile(path.join(profile,'activity-bar-hovers.json'),JSON.stringify({leftIcons,hoverChecks},null,2));
    await pipe.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:400,y:400},sessionId);
    console.log('checks', JSON.stringify(checks));
    assert.equal(checks.locale, catalog.locale);
    assert.equal(checks.handlersUnchanged, true);
    assert.equal(checks.extensionCommand, true);
    assert.equal(checks.commands['ccs.debug.project'], catalog.commands['ccs.debug.project'].target);
    assert.equal(checks.commands['ccs.buildProjects'], catalog.commands['ccs.buildProjects'].target);
    for (const label of [...Object.entries(catalog.submenus).filter(([key])=>key.split('/').length===2).map(([,e])=>e.target), ...(catalog.locale === 'ko' ? ['파일','편집','터미널'] : [])]) { assert(checks.menus.includes(label), label); assert(checks.visibleMenus.includes(label), 'Visible '+label); }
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
    const templateCheck = await evaluate(`(() => {
        const doc=new DOMParser().parseFromString('<body><section id="safe"><label>Properties for: cpu1_master [Debug]</label><select><option>General</option><option value="general">General</option></select></section><label id="outside">Properties for: user data</label></body>','text/html');
        const before=doc.body.innerHTML;
        const controller=(${translateStaticUi.toString()})({document:doc,MutationObserver},{test:{selector:'#safe',messages:{General:'일반'},templates:{'Properties for: {0}':'속성: {0}'}}});
        const options=doc.querySelectorAll('option');
        const protectedContent=doc.querySelector('label').textContent==='속성: cpu1_master [Debug]'&&options[0].textContent==='General'&&options[0].value==='General'&&options[1].textContent==='일반'&&options[1].value==='general'&&doc.querySelector('#outside').textContent==='Properties for: user data';
        controller.restore();return {protectedContent,restored:doc.body.innerHTML===before};
    })()`);
    assert.deepEqual(templateCheck,{protectedContent:true,restored:true});
    const metadataCheck = await evaluate(`(${checkMetadataUi.toString()})(window,${JSON.stringify(catalog)},${translateStaticUi.toString()})`);
    await fs.writeFile(path.join(profile, 'metadata-ui-verification.json'), JSON.stringify(metadataCheck, null, 2));
    assert.deepEqual(metadataCheck.mismatches, []);
    assert.equal(metadataCheck.valuesPreserved, true);
    assert.equal(metadataCheck.implicitChoicePreserved, true);
    assert.equal(metadataCheck.componentValuesPreserved, true);
    assert.equal(metadataCheck.componentAttributesRestored, true);
    assert.equal(metadataCheck.restored, true);
    const attributeCheck = await evaluate(`(() => {
        const doc=new DOMParser().parseFromString('<body><section id="safe"><label>constructor</label><input id="own" value="Target" placeholder="Target" title="Choose target" aria-label="Target"><div class="monaco-editor"><input id="code" placeholder="Target"></div><!-- a React marker --></section><input id="outside" placeholder="Target"></body>','text/html');
        const original=doc.body.innerHTML;
        const controller=(${translateStaticUi.toString()})({document:doc,MutationObserver}, {
            text:{selector:'#safe',messages:{'Common actions':'작업'}},
            input:{selector:'#safe input',messages:{},attributes:{placeholder:{Target:'대상'},title:{'Choose target':'대상 선택'},'aria-label':{Target:'대상'},value:{Target:'MUST NOT CHANGE'}}}
        });
        const own=doc.querySelector('#own');
        const protectedContent=own.value==='Target' && own.placeholder==='대상' && own.title==='대상 선택' && own.getAttribute('aria-label')==='대상' && doc.querySelector('#code').placeholder==='Target' && doc.querySelector('#outside').placeholder==='Target' && doc.querySelector('label').textContent==='constructor';
        controller.restore();
        return {protectedContent,restored:doc.body.innerHTML===original};
    })()`);
    assert.deepEqual(attributeCheck,{protectedContent:true,restored:true});
    assert.deepEqual(await evaluate(`(${checkLateDialogScope.toString()})(${translateStaticUi.toString()},window)`), {translated:true,restored:true});
    const dynamicCheck = await evaluate(`(async () => {
        const doc=new DOMParser().parseFromString('<body><section id="safe"><label>Ready</label><gc-widget-button label="Connect"></gc-widget-button></section></body>','text/html');
        const controller=(${translateStaticUi.toString()})({document:doc,MutationObserver}, {
            text:{selector:'#safe label',messages:{Ready:'준비',Busy:'실행 중'}},
            button:{selector:'#safe gc-widget-button',messages:{},attributes:{label:{Connect:'연결',Disconnect:'연결 해제'}}}
        });
        const label=doc.querySelector('label'),button=doc.querySelector('gc-widget-button');
        const initial=label.textContent==='준비' && button.getAttribute('label')==='연결';
        label.textContent='Busy';button.setAttribute('label','Disconnect');
        await new Promise(resolve=>setTimeout(resolve,0));
        const updated=label.textContent==='실행 중' && button.getAttribute('label')==='연결 해제';
        const section=doc.querySelector('section');section.remove();
        await new Promise(resolve=>setTimeout(resolve,0));
        const detachedRestored=label.textContent==='Busy' && button.getAttribute('label')==='Disconnect' && controller.count===0;
        doc.body.append(section);
        await new Promise(resolve=>setTimeout(resolve,0));
        controller.restore();
        return {initial,updated,detachedRestored,restored:label.textContent==='Busy' && button.getAttribute('label')==='Disconnect'};
    })()`);
    assert.deepEqual(dynamicCheck,{initial:true,updated:true,detachedRestored:true,restored:true});
    const shadowCheck = await evaluate(`(() => {
        const doc=new DOMParser().parseFromString('<body><gc-safe></gc-safe><gc-outside></gc-outside></body>','text/html');
        const safe=doc.querySelector('gc-safe').attachShadow({mode:'open'});
        const outside=doc.querySelector('gc-outside').attachShadow({mode:'open'});
        safe.innerHTML='<gc-widget-label id="heading"></gc-widget-label>';
        outside.innerHTML='<gc-widget-label id="heading"></gc-widget-label>';
        safe.querySelector('#heading').label='Get started';outside.querySelector('#heading').label='Get started';
        const controller=(${translateStaticUi.toString()})({document:doc,MutationObserver}, {
            heading:{shadowRoots:['gc-safe'],selector:'#heading',messages:{},attributes:{label:{'Get started':'시작하기'}}},
            nested:{shadowRoots:['gc-safe','gc-nested'],selector:'gc-widget-select',messages:{},attributes:{placeholder:{'Select device':'장치 선택'}}}
        });
        const nested=doc.createElement('gc-nested');safe.append(nested);
        const inner=nested.attachShadow({mode:'open'});inner.innerHTML='<gc-widget-select></gc-widget-select>';
        const select=inner.firstElementChild;select.placeholder='Select device';select.value='USER_DEVICE';
        controller.update();
        const protectedContent=safe.querySelector('#heading').label==='시작하기' && outside.querySelector('#heading').label==='Get started' && select.placeholder==='장치 선택' && select.value==='USER_DEVICE';
        controller.restore();
        return {protectedContent,restored:safe.querySelector('#heading').label==='Get started' && select.placeholder==='Select device' && !select.hasAttribute('placeholder')};
    })()`);
    assert.deepEqual(shadowCheck,{protectedContent:true,restored:true});
    const deviceHeading = await evaluate(`(() => {
        window.__ccstudioLocOverlay.update();
        const root=document.querySelector('gc-widget-device-detector-getting-started')?.shadowRoot;
        return {heading:root?.querySelector('#heading')?.label,
            placeholder:root?.querySelector('gc-widget-device-detector')?.shadowRoot?.querySelector('gc-widget-select')?.placeholder};
    })()`);
    if(catalog.ui['device-start-heading']) {
        assert.equal(deviceHeading.heading,catalog.ui['device-start-heading'].attributes.label['Get started']);
        assert.equal(deviceHeading.placeholder,catalog.ui['device-selection-placeholder'].attributes.placeholder['Select a board or device']);
    }

    if (survey === '--survey') await surveyUi(evaluate, (method, params) => pipe.call(method, params, sessionId), path.join(profile, 'survey'));

    await fs.writeFile(path.join(profile, 'verification.json'), JSON.stringify({ applied, checks, domCheck, attributeCheck, dynamicCheck, shadowCheck, deviceHeading }, null, 2));
    const screenshot = await pipe.call('Page.captureScreenshot', {}, sessionId);
    await fs.writeFile(path.join(profile, 'korean-ui.png'), Buffer.from(screenshot.data, 'base64'));
    const projectTitle=catalog.submenus['menubar/6_ccs_project'].target;
    const projectBox=await evaluate(`(() => {const e=[...document.querySelectorAll('.lm-MenuBar-itemLabel, .p-MenuBar-itemLabel')].find(n=>n.textContent===${JSON.stringify(projectTitle)});if(!e)return;const b=e.getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2};})()`);
    assert(projectBox,'Project menu is visible');
    await pipe.call('Input.dispatchMouseEvent',{type:'mousePressed',...projectBox,button:'left',clickCount:1},sessionId);
    await pipe.call('Input.dispatchMouseEvent',{type:'mouseReleased',...projectBox,button:'left',clickCount:1},sessionId);
    await pause(700);
    const projectMenu=await evaluate(`[...document.querySelectorAll('.lm-Menu-itemLabel, .p-Menu-itemLabel')].filter(e=>e.getBoundingClientRect().width>0).map(e=>e.textContent)`);
    const advancedTitle=catalog.submenus['menubar/6_ccs_project/2_ccs_build/9_ccs_advanced_build']?.target;
    if(advancedTitle)assert(projectMenu.includes(advancedTitle),'Advanced Build submenu is translated on screen');
    const menuShot=await pipe.call('Page.captureScreenshot',{},sessionId);
    await fs.writeFile(path.join(profile,'project-menu.png'),Buffer.from(menuShot.data,'base64'));
    await fs.writeFile(path.join(profile,'project-menu.json'),JSON.stringify(projectMenu,null,2));
    await pipe.call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27},sessionId);
    await pipe.call('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27},sessionId);
    const screens=[];
    for (const screen of [
        {name:'project-create',command:'ccs.createNewProject',selector:'#ccs-create-new-project-dialog'},
        {name:'project-import',command:'ccs.importProjects',selector:'#ccs-import-projects-dialog'},
        {name:'ccs-settings',command:'ccs.openPreferences',selector:'#ccs-preferences-dialog'},
        {name:'support',command:'ccs.support',selector:'.dialogBlock:has(.support-dialog-content-container)'},
        {name:'advanced-build',command:'ccs.customAdvancedBuild',selector:'#ccs-build-advanced-dialog'}
    ]) {
        const enabled=await evaluate(`(() => {const t=window.theia;return t.container.get(t['@theia/core/lib/common/command'].CommandRegistry).isEnabled(${JSON.stringify(screen.command)});})()`);
        if(!enabled){screens.push({...screen,available:false,reason:'command-disabled-in-empty-workspace'});continue;}
        await evaluate(`(() => {const t=window.theia;void t.container.get(t['@theia/core/lib/common/command'].CommandRegistry).executeCommand(${JSON.stringify(screen.command)});return true;})()`);
        let visible=false;
        for(let i=0;i<60;i++) {
            visible=await evaluate(`!!document.querySelector(${JSON.stringify(screen.selector)})`);
            if(visible)break;
            await pause(500);
        }
        if(!visible) {screens.push({...screen,available:false});continue;}
        await pause(1500);
        const details=await evaluate(`(() => {
            const root=document.querySelector(${JSON.stringify(screen.selector)});
            const walker=document.createTreeWalker(root,4),texts=[];
            while(walker.nextNode()) {
                const n=walker.currentNode;
                if(n.parentElement?.offsetParent!==null && !n.parentElement?.closest('input,textarea,[contenteditable],.monaco-editor,.xterm,pre,code')) {
                    const text=n.data.trim();if(text)texts.push(text);
                }
            }
            return {text:root.innerText,textNodes:texts};
        })()`);
        const screenshot=await pipe.call('Page.captureScreenshot',{},sessionId);
        await fs.writeFile(path.join(profile,screen.name+'.png'),Buffer.from(screenshot.data,'base64'));
        screens.push({...screen,available:true,...details});
        if(screen.name==='ccs-settings') {
            for(const label of ['일반','컴파일러','제품','변수','빌드','Clang-Tidy','Dropbox','디버그','런타임(RTOS) 객체 보기']) {
                const clicked=await evaluate(`(() => {const e=[...document.querySelectorAll('#ccs-preferences-dialog-tree .theia-TreeNode')].find(n=>n.textContent.trim()===${JSON.stringify(label)});e?.click();return !!e;})()`);
                if(!clicked) {screens.push({name:'settings-'+label,available:false});continue;}
                await pause(700);
                const text=await evaluate(`document.querySelector('#ccs-preferences-dialog').innerText`);
                screens.push({name:'settings-'+label,available:true,text});
                if(label==='빌드') {
                    const modes=await evaluate(`(() => {const e=document.querySelector('[id="ccs-preferences-dialog:build-page"] select');return e?[...e.options].map(o=>({value:o.value,label:o.textContent})):[];})()`);
                    for(const mode of modes) {
                        await evaluate(`(() => {const e=document.querySelector('[id="ccs-preferences-dialog:build-page"] select');e.value=${JSON.stringify(mode.value)};e.dispatchEvent(new Event('change'));return true;})()`);
                        await pause(200);
                        const policy=await evaluate(`[...document.querySelectorAll('[id="ccs-preferences-dialog:build-page"] ol > li')].map(n=>n.textContent)`);
                        screens.push({name:'build-mode',...mode,policy});
                    }
                }
            }
        }
        await pipe.call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27},sessionId);
        await pipe.call('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27},sessionId);
        await pause(500);
    }
    await fs.writeFile(path.join(profile,'screen-inventory.json'),JSON.stringify(screens,null,2));
    await evaluate('window.__ccstudioLocOverlay.restore(); true');
    const restored = await evaluate(`window.theia.container.get(window.theia['@theia/core/lib/common/command'].CommandRegistry).getCommand('ccs.debug.project').label`);
    assert.equal(restored, catalog.commands['ccs.debug.project'].source);
    assert.deepEqual(applied.mismatches, []);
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
