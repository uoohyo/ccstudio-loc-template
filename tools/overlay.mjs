// Wait until the reload command is registered; setting locale earlier loses the first reload.
export function prepareLocale(host, locale, selected) {
    const t = host.theia;
    const state = t?.['@theia/core/lib/browser/frontend-application-state']?.FrontendApplicationStateService;
    if (!t?.container || !state || t.container.get(state).state !== 'ready') return { ready: false };
    if (!selected && host.localStorage.getItem('localeId') !== locale) {
        const commands = t.container.get(t['@theia/core/lib/common/command'].CommandRegistry);
        if (!commands.getCommand('view.reload') || !commands.isEnabled('view.reload')) return { ready: false };
        host.localStorage.setItem('localeId', locale);
        commands.executeCommand('view.reload');
        return { ready: false, selected: true };
    }
    return { ready: t['@theia/core/lib/common/nls']?.nls.locale === locale };
}

// Executed in the isolated CCStudio renderer by the optional companion launcher.
export function applyOverlay(host, catalog, translateStaticUi) {
    const t = host.theia;
    const nls = t?.['@theia/core/lib/common/nls']?.nls;
    if (!t?.container || nls?.locale !== catalog.locale) return { ready: false };
    if (host.__ccstudioLocOverlay) return host.__ccstudioLocOverlay.report;
    const commands = t.container.get(t['@theia/core/lib/common/command'].CommandRegistry);
    const menus = t.container.get(t['@theia/core/lib/common/menu'].MenuModelRegistry);
    const changes = [];
    const report = { ready: true, commands: 0, menus: 0, mismatches: [] };
    let updating = false;
    function replace(object, field, entry, id, expected = entry.source) {
        if (object[field] === entry.target) return false;
        if (object[field] !== expected) {
            if (!report.mismatches.includes(id)) report.mismatches.push(id);
            return false;
        }
        changes.push({ object, field, source: object[field], target: entry.target });
        object[field] = entry.target;
        return true;
    }
    function update() {
        if (updating) return;
        updating = true;
        let changed = false;
        try {
            for (const [id, entry] of Object.entries(catalog.commands)) {
                const command = commands.getCommand(id);
                const expected = entry.format ? nls.localizeByDefault(entry.format.message, ...entry.format.args) : entry.source;
                if (command && replace(command, 'label', entry, id, expected)) {
                    report.commands++;
                    changed = true;
                }
            }
            function walk(node, path) {
                const entry = catalog.menus[path.join('/')];
                if (entry && node.action && replace(node.action, 'label', entry, path.join('/'))) {
                    report.menus++;
                    changed = true;
                }
                const submenu = catalog.submenus?.[path.join('/')];
                if (submenu && replace(node, 'label', submenu, path.join('/'))) {
                    report.menus++;
                    changed = true;
                }
                for (const child of node.children || []) walk(child, [...path, child.id]);
            }
            walk(menus.getMenu([]), []);
            if (changed) menus.onDidChangeEmitter.fire({ kind: 2, path: ['menubar'] });
        } finally {
            updating = false;
        }
    }
    const subscription = menus.onDidChange(update);
    let ui;
    function restore() {
        subscription.dispose();
        ui?.restore();
        for (const { object, field, source, target } of changes.reverse()) {
            if (object[field] === target) object[field] = source;
        }
        delete host.__ccstudioLocOverlay;
        menus.onDidChangeEmitter.fire({ kind: 2, path: ['menubar'] });
    }
    try {
        update();
        if (translateStaticUi && catalog.ui) ui = translateStaticUi(host, catalog.ui);
        Object.defineProperty(report, 'staticTexts', { enumerable: true, get: () => ui?.count || 0 });
        host.__ccstudioLocOverlay = { report, restore };
        return report;
    } catch (error) {
        restore();
        throw error;
    }
}
