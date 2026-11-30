export function checkMetadataUi(host, catalog, translateStaticUi) {
    const document = new host.DOMParser().parseFromString('<body><section id="ccs-properties-dialog"><div class="ccs-preferences-dialog-content-panel"><div id="ccs-properties-dialog:option-category-page:test"></div></div><div class="ccs-dbg-props"></div></section></body>', 'text/html');
    const compiler = document.querySelector('[id$=":test"]');
    const debug = document.querySelector('.ccs-dbg-props');
    const checks = [];
    for (const scope of ['compiler-option-labels', 'compiler-option-choices', 'debug-properties-options']) {
        const parent = scope === 'debug-properties-options' ? debug : compiler;
        for (const [source, target] of Object.entries(catalog.ui[scope].messages)) {
            const element = document.createElement(scope === 'compiler-option-choices' ? 'option' : 'label');
            element.textContent = source;
            if (element.tagName === 'OPTION') {
                element.value = 'machine-value-' + checks.length;
                const select = document.createElement('select');
                select.append(element);
                parent.append(select);
            } else parent.append(element);
            checks.push({element, target});
        }
    }
    let splitWarnings = 0;
    const messages = catalog.ui['debug-properties-options'].messages;
    for (const source of Object.keys(messages).filter(text => text.includes('\n'))) {
        const label = document.createElement('label');
        label.className = 'ccs-grid-item-2-cols ccs-text-debug-property-warning';
        let expected = '';
        for (const line of source.split('\n')) {
            const node = document.createTextNode(line);
            label.append(node, document.createElement('br'));
            const trimmed = line.trim();
            expected += messages[trimmed] ? line.replace(trimmed, () => messages[trimmed]) : line;
        }
        debug.append(label);
        checks.push({element: label, target: expected});
        splitWarnings++;
    }
    // Debug dropdown options without value use their display text as stored data.
    const choice = Object.keys(catalog.ui['debug-properties-options'].messages)[0];
    const select = document.createElement('select');
    const option = document.createElement('option');
    option.textContent = choice;
    select.append(option);
    debug.append(select);
    const input = document.createElement('input');
    input.type = 'radio'; input.value = choice; input.checked = true;
    debug.append(input);
    const controls = [...document.querySelectorAll('input, select')];
    const values = controls.map(element => [element.value, element.checked]);
    const prompts = catalog.ui['ccs-fixed-prompts'];
    if (prompts) {
        for (const [source, target] of Object.entries(prompts.messages)) {
            const element = document.createElement('div');
            element.className = 'theia-notification-message';
            element.textContent = source;
            document.body.append(element);
            checks.push({element, target});
        }
        const variable = 'C:\\사용자\\$& ${value}\\file 0x123.c';
        for (const [source, target] of Object.entries(prompts.templates)) {
            const element = document.createElement('div');
            element.className = 'theia-notification-message';
            element.textContent = source.replace('{0}', () => variable);
            document.body.append(element);
            checks.push({element, target: target.replace('{0}', () => variable)});
        }
    }
    const componentChecks = [];
    for (const [key, scope] of Object.entries(catalog.ui)) {
        if (!key.startsWith('component-')) continue;
        for (const [attribute, messages] of Object.entries(scope.attributes || {})) {
            for (const [source, target] of Object.entries(messages)) {
                const container = document.createElement(scope.shadowRoots[0]);
                let shadow = container.attachShadow({mode: 'open'});
                for (const selector of scope.shadowRoots.slice(1)) {
                    const nested = document.createElement(selector);
                    shadow.append(nested);
                    shadow = nested.attachShadow({mode: 'open'});
                }
                const element = document.createElement(scope.selector.match(/^[\w-]+/)[0]);
                const id = scope.selector.match(/#([\w-]+)/)?.[1];
                if (id) element.id = id;
                const className = scope.selector.match(/\.([\w-]+)/)?.[1];
                if (className) element.className = className;
                for (const match of scope.selector.matchAll(/\[([\w-]+)='([^']+)'\]/g)) element.setAttribute(match[1], match[2]);
                element[attribute] = source;
                element.value = 'unchanged user value';
                element.selectedValue = 'unchanged machine value';
                shadow.append(element);
                document.body.append(container);
                componentChecks.push({element, attribute, source, target});
            }
        }
    }
    const original = document.body.innerHTML;
    const controller = translateStaticUi({document, MutationObserver: host.MutationObserver}, catalog.ui);
    const mismatches = checks.filter(({element, target}) => element.textContent !== target).map(({element, target}) => ({actual: element.textContent, expected: target}));
    const valuesPreserved = JSON.stringify(values) === JSON.stringify(controls.map(element => [element.value, element.checked]));
    const implicitChoicePreserved = option.textContent === choice;
    for (const {element, attribute, target} of componentChecks) {
        if (element[attribute] !== target) mismatches.push({attribute, actual: element[attribute], expected: target});
    }
    const componentValuesPreserved = componentChecks.every(({element}) => element.value === 'unchanged user value' && element.selectedValue === 'unchanged machine value');
    controller.restore();
    const componentAttributesRestored = componentChecks.every(({element, attribute, source}) => element[attribute] === source);
    return {labels: checks.length, splitWarnings, componentAttributes: componentChecks.length, componentValuesPreserved, componentAttributesRestored, mismatches, valuesPreserved, implicitChoicePreserved, restored: document.body.innerHTML === original};
}
