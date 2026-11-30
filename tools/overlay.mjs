// Wait until the reload command is registered; setting locale earlier loses the first reload.
export function prepareLocale(host, locale, selected) {
    const t = host.theia;
    const state = t?.['@theia/core/lib/browser/frontend-application-state']?.FrontendApplicationStateService;
    if (!t?.container || !state || t.container.get(state).state !== 'ready') return { ready: false };
    if (selected && host.localStorage.getItem('localeId') !== locale && t['@theia/core/lib/common/nls']?.nls.locale !== locale) {
        return { ready: false, languageChanged: true };
    }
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
    if (host.__ccstudioLocOverlay) {
        host.__ccstudioLocOverlay.update();
        return host.__ccstudioLocOverlay.report;
    }
    const commands = t.container.get(t['@theia/core/lib/common/command'].CommandRegistry);
    const menus = t.container.get(t['@theia/core/lib/common/menu'].MenuModelRegistry);
    const changes = new Map();
    const changedCommands = new Set(), changedMenus = new Set();
    const changedWidgets = new Set(), changedTooltips = new Set(), containers = new Set();
    const report = { ready: true, commands: 0, menus: 0, mismatches: [] };
    let updating = false;
    let projectProgress;
    function replace(object, field, entry, id, expected = entry.source) {
        if (object[field] === entry.target || Object.values(entry.variants || {}).includes(object[field])) {
            report.mismatches = report.mismatches.filter(value => value !== id);
            return false;
        }
        if (Object.hasOwn(entry.variants || {}, object[field])) {
            expected = object[field];
            entry = { ...entry, target: entry.variants[expected] };
        }
        if (object[field] !== expected) {
            if (!report.mismatches.includes(id)) report.mismatches.push(id);
            return false;
        }
        report.mismatches = report.mismatches.filter(value => value !== id);
        let fields = changes.get(object);
        if (!fields) changes.set(object, fields = new Map());
        fields.set(field, { source: object[field], target: entry.target });
        object[field] = entry.target;
        return true;
    }
    function update() {
        if (updating) return;
        updating = true;
        let changed = false;
        try {
            const project = t['@ccs/ccstudio-project/lib/browser/project-service']?.CCSProjectService?.instance;
            if (catalog.progress && project?.messageService && !projectProgress) {
                const original = project.messageService;
                const wrapped = Object.create(original);
                wrapped.showProgress = (options, ...args) => {
                    const entry = Object.values(catalog.progress).find(entry => entry.source === options.text);
                    return original.showProgress(entry ? { ...options, text: entry.target } : options, ...args);
                };
                projectProgress = { project, original, wrapped };
                project.messageService = wrapped;
            }
            const projectCommands = t['@ccs/ccstudio-project/lib/browser/project-frontend-contribution']?.CCSProjectCommands;
            for (const command of Object.values(projectCommands || {})) {
                const entry = catalog.commands[command.id];
                if (!entry || typeof command.label_default !== 'string') continue;
                for (const field of ['label_default', 'label_override']) {
                    if (typeof command[field] === 'string' && replace(command, field, entry, command.id + '/' + field)) {
                        changedCommands.add(command.id);
                        changed = true;
                    }
                }
            }
            for (const [id, originalEntry] of Object.entries(catalog.commands)) {
                const command = commands.getCommand(id);
                let entry = originalEntry;
                if (['ccs.debug.selected.project', 'ccs.flash.selected.project'].includes(id)) {
                    const prefix = [entry.source, entry.target].find(label => command?.label?.startsWith(label + ' ('));
                    if (prefix && command.label.endsWith(')')) {
                        const suffix = command.label.slice(prefix.length);
                        entry = { ...entry, source: entry.source + suffix, target: entry.target + suffix };
                    }
                }
                const expected = entry.format ? nls.localizeByDefault(entry.format.message, ...entry.format.args) : entry.source;
                if (command && replace(command, 'label', entry, id, expected)) {
                    changedCommands.add(id);
                    report.commands = changedCommands.size;
                    changed = true;
                }
            }
            function walk(node, path) {
                const entry = catalog.menus[path.join('/')];
                if (entry && node.action && replace(node.action, 'label', entry, path.join('/'))) {
                    changedMenus.add(path.join('/'));
                    report.menus = changedMenus.size;
                    changed = true;
                }
                // Plugin menus snapshot the title instead of reading CommandRegistry later.
                const pluginEntry = !node.action && typeof node.run === 'function' && Object.hasOwn(catalog.commands, node.id) && catalog.commands[node.id];
                if (pluginEntry && Object.getOwnPropertyDescriptor(node, 'label')?.writable &&
                    replace(node, 'label', pluginEntry, path.join('/'))) {
                    changedMenus.add(path.join('/'));
                    report.menus = changedMenus.size;
                    changed = true;
                }
                const submenu = catalog.submenus?.[path.join('/')];
                const labelNode = node.delegate || node;
                const submenuSource = submenu?.format ? nls.localizeByDefault(submenu.format.message, ...submenu.format.args) : submenu?.source;
                if (submenu && Object.getOwnPropertyDescriptor(labelNode, 'label')?.writable &&
                    replace(labelNode, 'label', submenu, path.join('/'), submenuSource)) {
                    changedMenus.add(path.join('/'));
                    report.menus = changedMenus.size;
                    changed = true;
                }
                for (const child of node.children || []) walk(child, [...path, child.id]);
            }
            const shellKey = t['@theia/core/lib/browser/shell/application-shell']?.ApplicationShell;
            if (catalog.widgets && shellKey) {
                for (const widget of t.container.get(shellKey).widgets) {
                    const key = Object.hasOwn(catalog.widgets, widget.id) ? widget.id : widget.id.replace(/-\d+$/, '');
                    if (!Object.hasOwn(catalog.widgets, key)) continue;
                    const entry = catalog.widgets[key];
                    let titleChanged = false;
                    const originalTitles = widget.getParts?.().filter(part => part.originalContainerId === widget.id).map(part => part.originalContainerTitle) || [];
                    for (const object of [...originalTitles, widget.titleOptions, widget.title]) {
                        for (const field of ['label', 'caption']) {
                            const value = object?.[field];
                            if (typeof value !== 'string') continue;
                            const source = [entry.source, ...Object.keys(entry.variants || {})].find(source => value === source || value.startsWith(source + ' ('));
                            if (!source) continue;
                            const suffix = value.slice(source.length);
                            if (suffix && !/^ \(\d+\)$/.test(suffix)) continue;
                            if (replace(object, field, {source: value, target: (entry.variants?.[source] || entry.target) + suffix}, widget.id)) {
                                titleChanged = true;
                            }
                        }
                    }
                    if (titleChanged) {
                        changedWidgets.add(widget.id);
                        if (widget.titleOptions && typeof widget.updateTitle === 'function') {
                            containers.add(widget);
                            widget.updateTitle();
                        }
                    }
                }
                report.widgets = changedWidgets.size;
            }
            const toolbarKey = t['@theia/core/lib/browser/shell/tab-bar-toolbar/tab-bar-toolbar-registry']?.TabBarToolbarRegistry;
            if (toolbarKey) {
                const toolbar = t.container.get(toolbarKey);
                let toolbarChanged = false;
                for (const item of toolbar.items.values()) {
                    const action = item.action;
                    const entry = action && (Object.hasOwn(catalog.tooltips || {}, action.id) ? catalog.tooltips[action.id] :
                        Object.hasOwn(catalog.commands, action.command) && catalog.commands[action.command]);
                    if (entry && action.tooltip === entry.source && replace(action, 'tooltip', entry, action.id)) {
                        changedTooltips.add(action.id);
                        toolbarChanged = true;
                    }
                }
                if (toolbarChanged) toolbar.fireOnDidChange();
                report.tooltips = changedTooltips.size;
            }
            walk(menus.getMenu([]), []);
            ui?.update();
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
        if (projectProgress && projectProgress.project.messageService === projectProgress.wrapped) {
            projectProgress.project.messageService = projectProgress.original;
        }
        for (const [object, fields] of changes) {
            for (const [field, { source, target }] of fields) {
                if (object[field] === target) object[field] = source;
            }
        }
        changes.clear();
        for (const widget of containers) if (!widget.isDisposed) widget.updateTitle();
        containers.clear();
        const toolbarKey = t['@theia/core/lib/browser/shell/tab-bar-toolbar/tab-bar-toolbar-registry']?.TabBarToolbarRegistry;
        if (toolbarKey && changedTooltips.size) t.container.get(toolbarKey).fireOnDidChange();
        delete host.__ccstudioLocOverlay;
        menus.onDidChangeEmitter.fire({ kind: 2, path: ['menubar'] });
    }
    try {
        update();
        if (translateStaticUi && catalog.ui) ui = translateStaticUi(host, catalog.ui);
        Object.defineProperty(report, 'staticTexts', { enumerable: true, get: () => ui?.count || 0 });
        host.__ccstudioLocOverlay = { report, restore, update };
        return report;
    } catch (error) {
        restore();
        throw error;
    }
}
