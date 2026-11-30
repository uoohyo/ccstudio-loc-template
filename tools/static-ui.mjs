export function translateStaticUi(host, scopes) {
    const document = host.document;
    const changed = new Map();
    let count = 0;
    function translate(node) {
        if (node.nodeType !== 3 || !node.parentElement ||
            node.parentElement.closest('input, textarea, [contenteditable], .monaco-editor, .xterm, pre, code')) return;
        for (const scope of Object.values(scopes)) {
            if (!node.parentElement.closest(scope.selector)) continue;
            const source = node.data.trim();
            const target = scope.messages[source];
            if (!target || source === target) continue;
            const value = node.data.replace(source, () => target);
            if (!changed.has(node)) changed.set(node, { source: node.data, target: value });
            node.data = value;
            count++;
            break;
        }
    }
    function walk(root) {
        if (root.nodeType === 3) { translate(root); return; }
        const selector = Object.values(scopes).map(scope => scope.selector).join(', ');
        if (root.nodeType === 1 && !root.closest(selector)) {
            for (const child of root.querySelectorAll(selector)) walk(child);
            return;
        }
        const walker = document.createTreeWalker(root, 4);
        while (walker.nextNode()) translate(walker.currentNode);
    }
    for (const scope of Object.values(scopes)) {
        for (const root of document.querySelectorAll(scope.selector)) walk(root);
    }
    const observer = new host.MutationObserver(records => {
        for (const record of records) {
            if (record.type === 'characterData') translate(record.target);
            for (const node of record.addedNodes) walk(node);
        }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    return {
        get count() { return count; },
        restore() {
            observer.disconnect();
            for (const [node, value] of changed) if (node.data === value.target) node.data = value.source;
            changed.clear();
        }
    };
}
