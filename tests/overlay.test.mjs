import test from 'node:test';
import assert from 'node:assert/strict';
import { applyOverlay, prepareLocale } from '../tools/overlay.mjs';

function fixture() {
    const handler = () => { throw new Error('A translation must never execute a command'); };
    const command = { id: 'ccs.debug.project', label: 'Debug Project', handler };
    const action = { commandId: command.id, label: 'Debug Project', run: handler };
    const listeners = new Set();
    const menus = {
        getMenu: () => ({ children: [{ id: 'project', children: [{ id: 'debug', action }] }] }),
        onDidChange: fn => { listeners.add(fn); return { dispose: () => listeners.delete(fn) }; },
        onDidChangeEmitter: { fire: () => { for (const fn of listeners) fn(); } }
    };
    const registry = { getCommand: id => id === command.id ? command : undefined };
    const nls = { locale: 'ko' };
    const host = { theia: {
        '@theia/core/lib/common/nls': { nls },
        '@theia/core/lib/common/command': { CommandRegistry: 'commands' },
        '@theia/core/lib/common/menu': { MenuModelRegistry: 'menus' },
        container: { get: key => key === 'commands' ? registry : menus }
    } };
    const entry = { source: 'Debug Project', target: '프로젝트 디버그' };
    const catalog = { locale: 'ko', commands: { [command.id]: entry }, menus: { 'project/debug': entry } };
    return { host, catalog, command, action, handler, nls, listeners };
}

test('changes command and explicit menu labels, preserves handlers, restores', () => {
    const f = fixture();
    assert.deepEqual(applyOverlay(f.host, f.catalog), { ready: true, commands: 1, menus: 1, mismatches: [], staticTexts: 0 });
    assert.equal(f.command.label, '프로젝트 디버그');
    assert.equal(f.action.label, '프로젝트 디버그');
    assert.equal(f.command.handler, f.handler);
    assert.equal(f.action.run, f.handler);
    assert.equal(applyOverlay(f.host, f.catalog).commands, 1);
    f.host.__ccstudioLocOverlay.restore();
    assert.equal(f.command.label, 'Debug Project');
    assert.equal(f.action.label, 'Debug Project');
    assert.equal(f.listeners.size, 0);
});

test('does not overwrite a changed source or another locale', () => {
    const f = fixture();
    f.nls.locale = 'en';
    assert.deepEqual(applyOverlay(f.host, f.catalog), { ready: false });
    f.nls.locale = 'ko';
    f.command.label = 'Changed by a different extension';
    assert.deepEqual(applyOverlay(f.host, f.catalog).mismatches, ['ccs.debug.project']);
    assert.equal(f.command.label, 'Changed by a different extension');
});

test('restoration preserves a subsequent third party change', () => {
    const f = fixture();
    applyOverlay(f.host, f.catalog);
    f.command.label = 'A later change';
    f.host.__ccstudioLocOverlay.restore();
    assert.equal(f.command.label, 'A later change');
});

test('repeated native label refreshes do not inflate coverage counts', () => {
    const f = fixture();
    applyOverlay(f.host, f.catalog);
    for (let i = 0; i < 50; i++) {
        f.command.label = 'Debug Project';
        f.action.label = 'Debug Project';
        const report = applyOverlay(f.host, f.catalog);
        assert.equal(report.commands, 1);
        assert.equal(report.menus, 1);
    }
    f.host.__ccstudioLocOverlay.restore();
    assert.equal(f.command.label, 'Debug Project');
});

test('waits for startup before changing locale and requesting a reload', () => {
    let state = 'init', stored, reloads = 0;
    const nls = { locale: 'en' };
    const commands = { getCommand: () => ({}), isEnabled: () => true, executeCommand: () => { reloads++; } };
    const host = { localStorage: { getItem: () => stored, setItem: (_key, value) => { stored = value; } }, theia: {
        '@theia/core/lib/common/nls': { nls },
        '@theia/core/lib/browser/frontend-application-state': { FrontendApplicationStateService: 'state' },
        '@theia/core/lib/common/command': { CommandRegistry: 'commands' },
        container: { get: key => key === 'state' ? { state } : commands }
    } };
    assert.deepEqual(prepareLocale(host, 'ko', false), { ready: false });
    assert.equal(stored, undefined);
    assert.equal(reloads, 0);
    state = 'ready';
    assert.deepEqual(prepareLocale(host, 'ko', false), { ready: false, selected: true });
    assert.equal(stored, 'ko');
    assert.equal(reloads, 1);
    assert.deepEqual(prepareLocale(host, 'ko', true), { ready: false });
    nls.locale = 'ko';
    assert.deepEqual(prepareLocale(host, 'ko', true), { ready: true });
    assert.equal(reloads, 1);
});

test('restores partial label changes if applying a menu fails', () => {
    const f = fixture();
    f.catalog.menus = null;
    assert.throws(() => applyOverlay(f.host, f.catalog));
    assert.equal(f.command.label, 'Debug Project');
    assert.equal(f.listeners.size, 0);
});


test('a selected different display language stops locale forcing after initialization', () => {
    let stored = 'ko', reloads = 0;
    const nls = { locale: 'en' };
    const commands = { getCommand: () => ({}), isEnabled: () => true, executeCommand: () => { reloads++; } };
    const host = { localStorage: { getItem: () => stored, setItem: (_key, value) => { stored = value; } }, theia: {
        '@theia/core/lib/common/nls': { nls },
        '@theia/core/lib/browser/frontend-application-state': { FrontendApplicationStateService: 'state' },
        '@theia/core/lib/common/command': { CommandRegistry: 'commands' },
        container: { get: key => key === 'state' ? { state: 'ready' } : commands }
    } };
    assert.deepEqual(prepareLocale(host, 'ko', true), { ready: false });
    stored = 'en';
    assert.deepEqual(prepareLocale(host, 'ko', true), { ready: false, languageChanged: true });
    assert.equal(stored, 'en');
    assert.equal(reloads, 0);
});


test('translates copied plugin menu titles and linked submenus without changing handlers', () => {
    const f=fixture();
    const plugin={id:f.command.id,label:'Debug Project',run:f.handler};
    const submenu={id:'advanced',label:'Advanced Build',children:[plugin]};
    const link={id:'linked',delegate:submenu,get label(){return this.delegate.label;},get children(){return this.delegate.children;}};
    f.catalog.submenus={'project/linked':{source:'Advanced Build',target:'고급 빌드'}};
    f.host.theia.container.get('menus').getMenu=()=>({children:[{id:'project',children:[link]}]});
    applyOverlay(f.host,f.catalog);
    assert.equal(link.label,'고급 빌드');
    assert.equal(plugin.label,'프로젝트 디버그');
    assert.equal(plugin.run,f.handler);
    f.host.__ccstudioLocOverlay.restore();
    assert.equal(link.label,'Advanced Build');
    assert.equal(plugin.label,'Debug Project');
});

test('periodic overlay inspection updates a late plugin menu without a registry event', () => {
    const f=fixture(), children=[];
    f.host.theia.container.get('menus').getMenu=()=>({children});
    applyOverlay(f.host,f.catalog);
    const plugin={id:f.command.id,label:'Debug Project',run:f.handler};
    children.push(plugin);
    applyOverlay(f.host,f.catalog);
    assert.equal(plugin.label,'프로젝트 디버그');
    f.host.__ccstudioLocOverlay.restore();
    assert.equal(plugin.label,'Debug Project');
});


test('translates only declared dynamic title variants and restores their active source', () => {
    const f=fixture();
    f.catalog.commands[f.command.id].variants={'Checking for available updates...':'사용 가능한 업데이트 확인 중...'};
    applyOverlay(f.host,f.catalog);
    f.command.label='Checking for available updates...';
    const report=applyOverlay(f.host,f.catalog);
    assert.equal(f.command.label,'사용 가능한 업데이트 확인 중...');
    assert.deepEqual(report.mismatches,[]);
    f.host.__ccstudioLocOverlay.restore();
    assert.equal(f.command.label,'Checking for available updates...');
});

test('localizes activity-bar captions through their container title options and restores them', () => {
    const f = fixture();
    const widget = { id:'search-view-container', titleOptions:{label:'Search'}, title:{label:'Search: 검색',caption:'Search'},
        updateTitle() { this.title.label=this.titleOptions.label==='검색'?'검색':this.titleOptions.label+': 검색';this.title.caption=this.titleOptions.label; } };
    const get=f.host.theia.container.get;
    f.host.theia['@theia/core/lib/browser/shell/application-shell']={ApplicationShell:'shell'};
    f.host.theia.container.get=key=>key==='shell'?{widgets:[widget]}:get(key);
    f.catalog.widgets={ [widget.id]:{source:'Search',target:'검색'} };
    assert.equal(applyOverlay(f.host,f.catalog).widgets,1);
    assert.equal(widget.title.label,'검색');
    assert.equal(widget.title.caption,'검색');
    widget.updateTitle();
    assert.equal(widget.title.caption,'검색');
    f.host.__ccstudioLocOverlay.restore();
    assert.equal(widget.titleOptions.label,'Search');
    assert.equal(widget.title.caption,'Search');
    assert.equal(widget.title.label,'Search: 검색');
});

test('widget translation preserves a changed caption and unrelated user widget', () => {
    const f=fixture();
    const widgets=[{id:'trace-explorer',title:{label:'Trace',caption:'A custom caption'}},
        {id:'user-file',title:{label:'Trace',caption:'Trace'}}];
    const get=f.host.theia.container.get;
    f.host.theia['@theia/core/lib/browser/shell/application-shell']={ApplicationShell:'shell'};
    f.host.theia.container.get=key=>key==='shell'?{widgets}:get(key);
    f.catalog.widgets={'trace-explorer':{source:'Trace',target:'추적'}};
    applyOverlay(f.host,f.catalog);
    assert.equal(widgets[0].title.label,'추적');
    assert.equal(widgets[0].title.caption,'A custom caption');
    assert.equal(widgets[1].title.label,'Trace');
    f.host.__ccstudioLocOverlay.restore();
    assert.equal(widgets[0].title.label,'Trace');
});

test('toolbar tooltip translation preserves the action and restores its source', () => {
    const f=fixture();let updates=0;
    const action={id:'debug-toolbar',command:'ccs.debug.project',tooltip:'Debug Project',run:f.handler};
    const toolbar={items:new Map([[action.id,{action}]]),fireOnDidChange(){updates++;}};
    const get=f.host.theia.container.get;
    f.host.theia['@theia/core/lib/browser/shell/tab-bar-toolbar/tab-bar-toolbar-registry']={TabBarToolbarRegistry:'toolbar'};
    f.host.theia.container.get=key=>key==='toolbar'?toolbar:get(key);
    assert.equal(applyOverlay(f.host,f.catalog).tooltips,1);
    assert.equal(action.tooltip,'프로젝트 디버그');assert.equal(action.run,f.handler);
    f.host.__ccstudioLocOverlay.restore();
    assert.equal(action.tooltip,'Debug Project');assert.equal(updates,2);
});

test('an explicit tooltip source can differ from its command label without altering user text', () => {
    const f=fixture();
    const action={id:'debug-toolbar',command:'ccs.debug.project',tooltip:'Start the debugger',run:f.handler};
    const unknown={id:'user-toolbar',command:'user.command',tooltip:'Start the debugger'};
    const toolbar={items:new Map([['debug-toolbar',{action}],['user-toolbar',{action:unknown}]]),fireOnDidChange(){}};
    const get=f.host.theia.container.get;
    f.host.theia['@theia/core/lib/browser/shell/tab-bar-toolbar/tab-bar-toolbar-registry']={TabBarToolbarRegistry:'toolbar'};
    f.host.theia.container.get=key=>key==='toolbar'?toolbar:get(key);
    f.catalog.tooltips={'debug-toolbar':{source:'Start the debugger',target:'디버거 시작'}};
    applyOverlay(f.host,f.catalog);
    assert.equal(action.tooltip,'디버거 시작');assert.equal(action.run,f.handler);
    assert.equal(unknown.tooltip,'Start the debugger');
    assert.equal(f.command.label,'프로젝트 디버그');
    action.tooltip='A custom tooltip';
    applyOverlay(f.host,f.catalog);
    f.host.__ccstudioLocOverlay.restore();
    assert.equal(action.tooltip,'A custom tooltip');
});

test('project progress translation preserves cancellation, project names and the shared service', async () => {
    const f=fixture(); const calls=[]; const cancel=()=>{}; const progress={report(){},cancel(){}};
    const original={showProgress(options,handler){calls.push({receiver:this,options,handler});return Promise.resolve(progress);}};
    const project={messageService:original};
    f.host.theia['@ccs/ccstudio-project/lib/browser/project-service']={CCSProjectService:{instance:project}};
    f.catalog.progress={building:{source:'Building',target:'빌드 중'}};
    applyOverlay(f.host,f.catalog);
    const options={text:'Building',options:{cancelable:true}};
    assert.equal(await project.messageService.showProgress(options,cancel),progress);
    assert.equal(calls[0].receiver,original); assert.equal(calls[0].handler,cancel);
    assert.equal(calls[0].options.text,'빌드 중');assert.deepEqual(options,{text:'Building',options:{cancelable:true}});
    await project.messageService.showProgress({text:'cpu1_master'},cancel);
    assert.equal(calls[1].options.text,'cpu1_master');
    original.showProgress(options,cancel);assert.equal(calls[2].options.text,'Building');
    f.host.__ccstudioLocOverlay.restore();assert.equal(project.messageService,original);
});

test('numbered debugger views translate late titles and preserve instance numbers', () => {
    const f=fixture();
    const widgets=[{id:'ccs-memory-view-2',title:{label:'Memory (2)',caption:'Memory (2)'}},
        {id:'ccs-memory-view-custom',title:{label:'Memory',caption:'User memory'}},
        {id:'user-file-2',title:{label:'Memory (2)'}}];
    const get=f.host.theia.container.get;
    f.host.theia['@theia/core/lib/browser/shell/application-shell']={ApplicationShell:'shell'};
    f.host.theia.container.get=key=>key==='shell'?{widgets}:get(key);
    f.catalog.widgets={'ccs-memory-view':{source:'Memory',target:'메모리'}};
    applyOverlay(f.host,f.catalog);
    assert.equal(widgets[0].title.label,'메모리 (2)');
    assert.equal(widgets[1].title.label,'Memory');
    assert.equal(widgets[2].title.label,'Memory (2)');
    widgets.push({id:'ccs-memory-view-1',title:{label:'Memory (1)',caption:'A user caption'}});
    f.host.__ccstudioLocOverlay.update();
    assert.equal(widgets[3].title.label,'메모리 (1)');
    assert.equal(widgets[3].title.caption,'A user caption');
    f.host.__ccstudioLocOverlay.restore();
    assert.equal(widgets[0].title.label,'Memory (2)');
    assert.equal(widgets[3].title.label,'Memory (1)');
});

test('translates TI dynamic command fields without replacing their getter or handlers', () => {
    const f = fixture();
    const source = {id:f.command.id,label_default:'Debug Project',get label(){return this.label_override ?? this.label_default;}};
    f.host.theia['@ccs/ccstudio-project/lib/browser/project-frontend-contribution'] = {CCSProjectCommands:{DYNAMIC:source}};
    const getter=Object.getOwnPropertyDescriptor(source,'label').get;
    f.catalog.commands[source.id].variants={'Debug File':'파일 디버그'};
    applyOverlay(f.host,f.catalog);
    assert.equal(source.label,'프로젝트 디버그');
    source.label_override='Debug File';
    f.host.__ccstudioLocOverlay.update();
    assert.equal(source.label,'파일 디버그');
    assert.equal(Object.getOwnPropertyDescriptor(source,'label').get,getter);
    f.host.__ccstudioLocOverlay.restore();
    assert.equal(source.label_default,'Debug Project');
    assert.equal(source.label_override,'Debug File');
    assert.equal(f.command.handler,f.handler);
});

test('keeps a restored view container caption localized and preserves moved parts', () => {
    const f=fixture(), original={label:'C2000 IDE Assist'}, moved={label:'User panel'};
    const widget={id:'c2000',titleOptions:{...original},title:{...original,caption:original.label},
        getParts:()=>[{originalContainerId:'c2000',originalContainerTitle:original},{originalContainerId:'custom',originalContainerTitle:moved}],
        updateTitle(){this.titleOptions={...original};this.title.label=original.label;this.title.caption=original.label;}};
    const get=f.host.theia.container.get;
    f.host.theia['@theia/core/lib/browser/shell/application-shell']={ApplicationShell:'shell'};
    f.host.theia.container.get=key=>key==='shell'?{widgets:[widget]}:get(key);
    f.catalog.widgets={c2000:{source:original.label,target:'C2000 IDE 도우미'}};
    applyOverlay(f.host,f.catalog);
    widget.updateTitle();
    assert.equal(widget.title.caption,'C2000 IDE 도우미');
    assert.equal(moved.label,'User panel');
    f.host.__ccstudioLocOverlay.restore();
    assert.equal(original.label,'C2000 IDE Assist');
    assert.equal(widget.title.caption,'C2000 IDE Assist');
});

test('translates an explicit runtime widget title variant', () => {
    const f=fixture(),widget={id:'collateral',title:{label:'C2000 COLLATERAL',caption:''}};
    const get=f.host.theia.container.get;
    f.host.theia['@theia/core/lib/browser/shell/application-shell']={ApplicationShell:'shell'};
    f.host.theia.container.get=key=>key==='shell'?{widgets:[widget]}:get(key);
    f.catalog.widgets={collateral:{source:'C2000 Collaterals',target:'C2000 자료',variants:{'C2000 COLLATERAL':'C2000 자료'}}};
    applyOverlay(f.host,f.catalog);
    assert.equal(widget.title.label,'C2000 자료');
    f.host.__ccstudioLocOverlay.restore();
    assert.equal(widget.title.label,'C2000 COLLATERAL');
});

test('preserves the selected project suffix in debug and flash command labels', () => {
    const f=fixture();f.command.id='ccs.debug.selected.project';f.command.label='Debug Project (motor_test...)';
    f.catalog.commands={[f.command.id]:{source:'Debug Project',target:'프로젝트 디버그'}};
    applyOverlay(f.host,f.catalog);
    assert.equal(f.command.label,'프로젝트 디버그 (motor_test...)');
    assert.deepEqual(applyOverlay(f.host,f.catalog).mismatches,[]);
    f.host.__ccstudioLocOverlay.restore();
    assert.equal(f.command.label,'Debug Project (motor_test...)');
    assert.equal(f.command.handler,f.handler);
});
