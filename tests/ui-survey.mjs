import fs from 'node:fs/promises';
import path from 'node:path';

// Only view/dialog entry points: no program load, target write, export, or build action.
export const surveyCommands = [
 'ccstudio.getting.started.open.cmd','ccs.createNewProject','ccs.importProjects','ccs.openPreferences',
 'preferences:open','ccs.debug.openThreadsView','ccs.debug.openCallStackView',
 'ccs.debug.openVariablesView','ccs.debug.openWatchView','ccs.debug.openBreakpointsView',
 'ccs.debug.openTargetConfigView','ccs.debug.openDebugView','ccs.memory','ccs.memory.view.properties',
 'ccs.register','ccs.disassembly','ccs.rov','ccs.time.graph','ccs.time.graph.properties.toolbar',
 'ccs.fft.mag.graph','ccs.fft.mag.graph.properties.toolbar','ccs.fft.phase.graph',
 'ccs.fft.phase.graph.properties.toolbar','ccs.fft.waterfall.graph','ccs.fft.waterfall.graph.properties.toolbar',
 'ccs.memory.allocation.view.toggle','ccs.stack.usage.view.toggle','ccs.memory.map.view.toggle',
 'ccs.modules','ccs.gel.files.view.toggle','ccs.scripts.view.toggle','ccs.debug.output',
 'ccs.gel.output','ccs.serial.console','ccs.scripting.console','problemsView:toggle',
 'outlineView:toggle','property-view:toggle','search-in-workspace.open',
 'plugin.view-container.workbench.view.extension.c2000-idea-activitybarViewContainer.toggle',
 'plugin.view-container.workbench.view.extension.ccstudio-ai-agent-config.toggle'
];

export function snapshot(host) {
 const visible = element => {
  const rect=element.getBoundingClientRect(),style=host.getComputedStyle(element);
  let left=Math.max(0,rect.left),top=Math.max(0,rect.top),right=Math.min(host.innerWidth,rect.right),bottom=Math.min(host.innerHeight,rect.bottom);
  if(style.visibility==='hidden'||style.display==='none'||!rect.width||!rect.height)return false;
  for(let parent=element.parentElement||element.getRootNode().host;parent;parent=parent.parentElement||parent.getRootNode().host){
   const css=host.getComputedStyle(parent),box=parent.getBoundingClientRect();
   if(css.visibility==='hidden'||css.display==='none')return false;
   if(/hidden|clip|auto|scroll/.test(css.overflowX)){left=Math.max(left,box.left);right=Math.min(right,box.right);}
   if(/hidden|clip|auto|scroll/.test(css.overflowY)){top=Math.max(top,box.top);bottom=Math.min(bottom,box.bottom);}
  }
  return right>left&&bottom>top;
 };
 const roots=[host.document];
 const texts=[], attributes=[];
 for(let i=0;i<roots.length;i++) {
  const root=roots[i];
  for(const el of root.querySelectorAll('*')) {
   if(el.shadowRoot) roots.push(el.shadowRoot);
   if(!visible(el)||el.closest('script,style,.monaco-editor,.xterm,pre,code,[contenteditable]'))continue;
   if(!el.matches('input,textarea'))for(const node of el.childNodes) if(node.nodeType===3&&node.data.trim())texts.push({text:node.data.trim(),tag:el.tagName,id:el.id,className:typeof el.className==='string'?el.className:''});
   for(const name of ['title','placeholder','aria-label','label','caption','heading','tooltip']) {
    const value=el.getAttribute(name)||(el.tagName.startsWith('GC-')&&typeof el[name]==='string'?el[name]:'');
    if(value)attributes.push({name,value,tag:el.tagName,id:el.id});
   }
  }
 }
 const t=host.theia,shell=t.container.get(t['@theia/core/lib/browser/shell/application-shell'].ApplicationShell);
 return {texts,attributes,viewport:{width:host.innerWidth,height:host.innerHeight},dialogs:[...host.document.querySelectorAll('.dialogBlock')].filter(visible).map(e=>({id:e.id,text:e.innerText})),widgets:shell.widgets.map(w=>({id:w.id,title:w.title.label,visible:w.isVisible})),error:host.__surveyError};
}

export async function surveyUi(evaluate, input, directory) {
 await fs.mkdir(directory);
 const evidence=[];
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 async function capture(id,details={}) {
  const state=await evaluate(`(${snapshot.toString()})(window)`);
  const screenshot=await input('Page.captureScreenshot',{});
  await fs.writeFile(path.join(directory,id+'.png'),Buffer.from(screenshot.data,'base64'));
  await fs.writeFile(path.join(directory,id+'.json'),JSON.stringify(state,null,2));
  evidence.push({id,...details,error:state.error,dialogs:state.dialogs.map(d=>d.id),visibleWidgets:state.widgets.filter(w=>w.visible)});
  await fs.writeFile(path.join(directory,'index.json'),JSON.stringify(evidence,null,2));
 }
 for(const id of surveyCommands) {
  const invoked=await evaluate(`(() => {const t=window.theia,r=t.container.get(t['@theia/core/lib/common/command'].CommandRegistry);window.__surveyError=undefined;if(!r.getCommand(${JSON.stringify(id)}))return 'unavailable';if(!r.isEnabled(${JSON.stringify(id)}))return 'disabled';void r.executeCommand(${JSON.stringify(id)}).catch(e=>window.__surveyError=String(e));return 'invoked';})()`);
  await pause(1300);
  await capture(id,{invoked});
  if(id==='ccs.openPreferences') {
   const labels=await evaluate(`Array.from(document.querySelectorAll('#ccs-preferences-dialog-tree .theia-TreeNodeSegment[id]')).map(e=>({id:e.id,text:e.innerText}))`);
   for(let i=0;i<labels.length;i++) {
    const clicked=await evaluate(`(() => {const e=document.getElementById(${JSON.stringify(labels[i].id)});if(!e)return false;e.click();return true;})()`);
    if(!clicked)throw new Error('Settings navigation node is missing: '+labels[i].id);
    await pause(400);
    const selected=await evaluate(`document.getElementById(${JSON.stringify(labels[i].id)})?.closest('.theia-TreeNode')?.className`);
    await capture('ccs-settings-'+i,{node:labels[i],selected,selectionVerified:!!selected?.includes('theia-mod-selected')});
   }
  }
  for(let i=0;i<2;i++) {
   await input('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   await input('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  }
 }
 return evidence;
}
