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
