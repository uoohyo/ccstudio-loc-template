// Run inside the CCS renderer with the production translator passed explicitly.
export async function checkLateDialogScope(translateStaticUi, host) {
    const doc = new host.DOMParser().parseFromString('<body><section class="dialogBlock"><header>Graph</header><main></main></section></body>', 'text/html');
    const controller = translateStaticUi({document:doc, MutationObserver:host.MutationObserver}, {
        title:{selector:'.dialogBlock:has(#graph) header',messages:{Graph:'그래프'}}
    });
    doc.querySelector('main').innerHTML = '<div id="graph"></div>';
    await new Promise(resolve => host.setTimeout(resolve, 0));
    const translated = doc.querySelector('header').textContent === '그래프';
    controller.restore();
    return {translated, restored:doc.querySelector('header').textContent === 'Graph'};
}
