export function translateStaticUi(host, scopes, scopeRoot = host.document.body) {
    const document = host.document;
    const displayAttributes = ['title', 'placeholder', 'aria-label', 'label', 'caption', 'heading', 'tooltip'];
    const localScopes = Object.values(scopes).filter(scope => !scope.shadowRoots);
    const shadowControllers = new Map();
    const changed = new Map();
    const attributes = new Map();
    function translate(node) {
        if (node.nodeType !== 3 || !node.parentElement ||
            node.parentElement.closest('input, textarea, [contenteditable], .monaco-editor, .xterm, pre, code')) return;
        const option = node.parentElement.closest('option');
        if (option && !option.hasAttribute('value')) return;
        for (const scope of localScopes) {
            if (!node.parentElement.closest(scope.selector)) continue;
            const source = node.data.trim();
            let target = Object.hasOwn(scope.messages, source) ? scope.messages[source] : undefined;
            if (!target) for (const [pattern, translation] of Object.entries(scope.templates || {})) {
                const [prefix, suffix] = pattern.split('{0}');
                if (suffix === undefined || source.length < prefix.length + suffix.length ||
                    !source.startsWith(prefix) || !source.endsWith(suffix)) continue;
                target = translation.replace('{0}', () => source.slice(prefix.length, source.length - suffix.length));
                break;
            }
            if (!target || source === target) continue;
            const value = node.data.replace(source, () => target);
            changed.set(node, { source: node.data, target: value });
            node.data = value;
            break;
        }
    }
    function translateAttributes(element) {
        if (element.nodeType !== 1 || element.closest('[contenteditable], .monaco-editor, .xterm, pre, code')) return;
        for (const scope of localScopes) {
            if (!scope.attributes || !element.matches(scope.selector)) continue;
            for (const [name, messages] of Object.entries(scope.attributes)) {
                if (!displayAttributes.includes(name)) continue;
                const property = !element.hasAttribute(name) && element.tagName.startsWith('GC-') && typeof element[name] === 'string';
                const source = property ? element[name] : element.getAttribute(name);
                const target = Object.hasOwn(messages, source) ? messages[source] : undefined;
                if (!target || target === source) continue;
                let values = attributes.get(element);
                if (!values) attributes.set(element, values = new Map());
                values.set(name, { source, target, property });
                if (property) element[name] = target; else element.setAttribute(name, target);
            }
        }
    }
    function walk(root) {
        if (root.nodeType === 3) { translate(root); return; }
        if (typeof root.querySelectorAll !== 'function') return;
        const selector = localScopes.map(scope => scope.selector).join(', ');
        if (!selector) return;
        if (root.nodeType === 1 && !root.closest(selector)) {
            for (const child of root.querySelectorAll(selector)) walk(child);
            return;
        }
        translateAttributes(root);
        for (const element of root.querySelectorAll(displayAttributes.map(name => `[${name}]`).join(', '))) translateAttributes(element);
        const walker = document.createTreeWalker(root, 4);
        while (walker.nextNode()) translate(walker.currentNode);
    }
    for (const scope of localScopes) {
        for (const root of scopeRoot.querySelectorAll(scope.selector)) walk(root);
    }
    function update() {
        for (const scope of localScopes) if (scope.attributes) {
            for (const element of scopeRoot.querySelectorAll(scope.selector)) translateAttributes(element);
        }
        for (const [key, scope] of Object.entries(scopes)) {
            if (!scope.shadowRoots) continue;
            let roots = [scopeRoot];
            for (const selector of scope.shadowRoots) {
                roots = roots.flatMap(root => [...root.querySelectorAll(selector)].map(element => element.shadowRoot).filter(Boolean));
            }
            let controllers = shadowControllers.get(key);
            if (!controllers) shadowControllers.set(key, controllers = new Map());
            for (const root of roots) if (!controllers.has(root)) {
                const nested = { ...scope }; delete nested.shadowRoots;
                controllers.set(root, translateStaticUi(host, { [key]: nested }, root));
            }
            for (const [root, controller] of controllers) if (!root.host.isConnected) {
                controller.restore(); controllers.delete(root);
            } else controller.update();
        }
    }
    function restoreAttributes(element, values) {
        for (const [name, value] of values) {
            const current = value.property ? element[name] : element.getAttribute(name);
            if (current !== value.target) continue;
            if (value.property) element[name] = value.source; else element.setAttribute(name, value.source);
        }
    }
    const observer = new host.MutationObserver(records => {
        for (const record of records) {
            if (record.type === 'characterData') translate(record.target);
            if (record.type === 'attributes') translateAttributes(record.target);
            for (const node of record.addedNodes) walk(node);
        }
        // A dialog title can precede the body that makes its :has() scope match.
        if (records.some(record => record.type === 'childList' && record.addedNodes.length)) {
            for (const scope of localScopes) if (scope.selector.includes(':has(')) {
                for (const root of scopeRoot.querySelectorAll(scope.selector)) walk(root);
            }
        }
        // React replaces nodes; release detached translations after restoring their source.
        for (const [node, value] of changed) if (!node.isConnected) {
            if (node.data === value.target) node.data = value.source;
            changed.delete(node);
        }
        for (const [element, values] of attributes) if (!element.isConnected) {
            restoreAttributes(element, values);
            attributes.delete(element);
        }
    });
    observer.observe(scopeRoot, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: displayAttributes });
    update();
    return {
        update,
        get count() {
            return changed.size + [...attributes.values()].reduce((sum, values) => sum + values.size, 0) +
                [...shadowControllers.values()].reduce((sum, controllers) => sum + [...controllers.values()].reduce((n, controller) => n + controller.count, 0), 0);
        },
        restore() {
            observer.disconnect();
            for (const controllers of shadowControllers.values()) for (const controller of controllers.values()) controller.restore();
            shadowControllers.clear();
            for (const [node, value] of changed) if (node.data === value.target) node.data = value.source;
            changed.clear();
            for (const [element, values] of attributes) {
                restoreAttributes(element, values);
            }
            attributes.clear();
        }
    };
}
