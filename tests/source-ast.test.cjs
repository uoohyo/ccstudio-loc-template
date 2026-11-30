const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze } = require('../tools/audit_ui_ast.cjs');
const parser = process.env.CCS_TYPESCRIPT;
const ts = parser && require(parser);
const inspect = source => analyze(ts, [{file:'fixture.tsx',source}]);

test('AST audit resolves conditional titles, joined constants and JSX text', {skip:!ts}, () => {
    const result=inspect(`const title=editing?'Modify Core Group':'New Core Group'; const PREFIX='Read '; const message=PREFIX+'the registers.'; const view=<div title={title}>Register Map</div>; showInformationMessage(message);`);
    for(const value of ['Modify Core Group','New Core Group','Read the registers.','Register Map']) assert(result.candidates.some(c=>c.text===value),value);
    assert.deepEqual(result.diagnostics,[]);
});
test('AST audit preserves numeric expressions and mutable or shadowed variables', {skip:!ts}, () => {
    const result=inspect('const title="Global"; let caption="Changeable"; function draw(title){const view={label:`View ${index + 1}`,title,caption};}');
    assert(result.candidates.some(c=>c.text==='View ${index + 1}'));
    assert(!result.candidates.some(c=>c.kind==='display-property'&&['Global','Changeable'].includes(c.text)));
});
test('AST audit records numbered widget IDs and declared shadow hosts', {skip:!ts}, () => {
    const result=inspect('@Component({tag:"gc-example",shadow:true}) class View {static {this.ID="ccs-view";} init(){this.id=`${View.ID}-${number}`;}}');
    assert(result.identifiers.some(w=>w.field==='id'&&w.expression.includes('${number}')));
    assert.deepEqual(result.shadowHosts.map(h=>[h.tag,h.shadow]),[['gc-example',true]]);
});
test('AST audit reports parse errors instead of treating unreadable files as covered', {skip:!ts}, () => {
    assert(inspect('const title = ;').diagnostics.length>0);
});
test('AST audit includes hover markdown and reports bounded expansion', {skip:!ts}, () => {
    const result=inspect('md.appendMarkdown("View Register Description in TRM"); const label=' + Array(6).fill('(flag?"a":"b")').join('+') + ';');
    assert(result.candidates.some(c=>c.kind==='markdown-call'&&c.text==='View Register Description in TRM'));
    assert(result.limits.some(c=>c.reason==='more-than-32-string-combinations'));
});
test('AST audit separates input values and generated preference IDs from ordinary labels', {skip:!ts}, () => {
    const result=analyze(ts,[{file:'debug-preferences.js',source:'exports.KEY="CCS.debug.showAddress"; const field={defaultValue:"Module"};'}]);
    assert.deepEqual(result.preferenceIds.map(p=>p.id),['CCS.debug.showAddress']);
    assert(result.candidates.some(c=>c.text==='Module'&&c.valueBound));
});
