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
    const original = document.body.innerHTML;
    const controller = translateStaticUi({document, MutationObserver: host.MutationObserver}, catalog.ui);
    const mismatches = checks.filter(({element, target}) => element.textContent !== target).map(({element, target}) => ({actual: element.textContent, expected: target}));
    const valuesPreserved = JSON.stringify(values) === JSON.stringify(controls.map(element => [element.value, element.checked]));
    const implicitChoicePreserved = option.textContent === choice;
    controller.restore();
    return {labels: checks.length, mismatches, valuesPreserved, implicitChoicePreserved, restored: document.body.innerHTML === original};
}
