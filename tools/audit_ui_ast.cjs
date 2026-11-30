// Reads installed source with a supplied TypeScript parser; it never loads CCS modules.
const fs = require('node:fs');
const fields = new Set(['title', 'label', 'caption', 'heading', 'tooltip', 'placeholder',
    'description', 'markdownDescription', 'textContent', 'innerText', 'message', 'text', 'hoverMessage']);

function analyze(ts, sources) {
    const candidates = [], identifiers = [], preferenceIds = [], shadowHosts = [], webviews = [], diagnostics = [], limits = [];
    for (const { file, source } of sources) {
        const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true,
            file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.JS);
        const line = node => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        for (const error of sf.parseDiagnostics) diagnostics.push({ file,
            line: sf.getLineAndCharacterOfPosition(error.start || 0).line + 1,
            message: ts.flattenDiagnosticMessageText(error.messageText, '\n') });
        function constant(node) {
            for (let scope = node.parent; scope; scope = scope.parent) {
                if (scope.parameters?.some(p => p.name.getText(sf) === node.text)) return;
                for (const statement of scope.statements || []) {
                    if (!ts.isVariableStatement(statement)) continue;
                    for (const declaration of statement.declarationList.declarations) {
                        if (declaration.name.getText(sf) === node.text) {
                            return statement.declarationList.flags & ts.NodeFlags.Const ? declaration.initializer : undefined;
                        }
                    }
                }
            }
        }
        function values(node, seen = new Set()) {
            if (!node) return [];
            const unknown = () => [{ text: '${' + node.getText(sf) + '}', literal: '', dynamic: true }];
            if (seen.has(node) || seen.size > 12) {
                limits.push({file, line: line(node), reason: 'expression-cycle-or-depth'});
                return unknown();
            }
            seen = new Set(seen).add(node);
            if (ts.isStringLiteralLike(node)) return [{ text: node.text, literal: node.text, dynamic: false }];
            if (ts.isNumericLiteral(node)) return [{ text: node.text, literal: '', dynamic: false }];
            if (ts.isIdentifier(node)) {
                const declaration = constant(node);
                return declaration ? values(declaration, seen) : unknown();
            }
            if (ts.isParenthesizedExpression(node)) return values(node.expression, seen);
            if (ts.isConditionalExpression(node)) return [...values(node.whenTrue, seen), ...values(node.whenFalse, seen)];
            const combine = (a, b) => {
                if (a.length * b.length > 32) limits.push({file, line: line(node), reason: 'more-than-32-string-combinations'});
                return a.flatMap(x => b.map(y => ({ text: x.text + y.text,
                    literal: x.literal + y.literal, dynamic: x.dynamic || y.dynamic }))).slice(0, 32);
            };
            if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
                const a = values(node.left, seen), b = values(node.right, seen);
                // Numeric addition inside an interpolation is one value, not two strings.
                if (![...a, ...b].some(value => value.literal)) return unknown();
                return combine(a, b);
            }
            if (ts.isTemplateExpression(node)) {
                let result = [{ text: node.head.text, literal: node.head.text, dynamic: false }];
                for (const span of node.templateSpans) result = combine(result,
                    combine(values(span.expression, seen), [{ text: span.literal.text, literal: span.literal.text, dynamic: false }]));
                return result;
            }
            return unknown();
        }
        function add(node, kind, extra = {}) {
            for (const value of values(node)) if (/[A-Za-z]/.test(value.literal)) {
                candidates.push({ file, line: line(node), kind, text: value.text, dynamic: value.dynamic, ...extra });
            }
        }
        function visit(node) {
            if (ts.isStringLiteralLike(node) && /preferences[^/]*\.js$/.test(file) && /^CCS\.[A-Za-z0-9_.]+$/.test(node.text)) {
                preferenceIds.push({file, line: line(node), id: node.text});
            }
            if (ts.isVariableDeclaration(node) && node.initializer &&
                (fields.has(node.name.getText(sf)) || /_(?:MESSAGE|LABEL|TITLE)$/.test(node.name.getText(sf)))) add(node.initializer, 'display-local');
            if (ts.isShorthandPropertyAssignment(node) && fields.has(node.name.text)) add(node.name, 'display-property');
            if (ts.isPropertyAssignment(node) && fields.has(node.name.getText(sf).replace(/^['"]|['"]$/g, ''))) add(node.initializer, 'display-property');
            if (ts.isPropertyAssignment(node) && node.name.getText(sf) === 'defaultValue') add(node.initializer, 'input-default-value', {valueBound:true});
            if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left)) {
                const field = node.left.name.text;
                if (fields.has(field) || fields.has(field.toLowerCase())) add(node.right, 'display-assignment');
                else if (/(?:InfoMessages|Messages)\./.test(node.left.getText(sf))) add(node.right, 'message-constant');
                if (field === 'html') webviews.push({file, line: line(node), expression: node.right.getText(sf).slice(0, 250)});
                if (field === 'id' || field === 'ID') {
                    const owner = (() => {let p = node.parent; while (p && !ts.isClassLike(p)) p = p.parent; return p?.name?.text;})();
                    identifiers.push({ file, line: line(node), owner, field, expression: node.right.getText(sf), values: values(node.right).map(v => v.text) });
                }
            }
            if (ts.isCallExpression(node)) {
                const name = node.expression.getText(sf);
                if (/(?:createElement)$/.test(name)) for (const child of node.arguments.slice(2)) if (!ts.isCallExpression(child)) add(child, 'react-child');
                if (/(?:appendAcceptButton|appendCloseButton|showInformationMessage|showWarningMessage|showErrorMessage|messageService\.(?:info|warn|error))$/.test(name)) {
                    for (const argument of node.arguments) if (!ts.isObjectLiteralExpression(argument)) add(argument, 'message-call');
                }
                if (/\.(?:appendMarkdown|appendText)$/.test(name) && node.arguments[0]) add(node.arguments[0], 'markdown-call');
                if (/(?:\.localize|\.localizeByDefault|\.l10n\.t)$/.test(name)) {
                    for (const argument of node.arguments) if (ts.isStringLiteralLike(argument) && argument.text.includes(' ')) add(argument, 'localized-call');
                }
                if (name === 'Component' && node.arguments[0] && ts.isObjectLiteralExpression(node.arguments[0])) {
                    const props = Object.fromEntries(node.arguments[0].properties.filter(ts.isPropertyAssignment).map(p => [p.name.getText(sf), p.initializer.getText(sf)]));
                    if (props.tag) shadowHosts.push({ file, line: line(node), tag: props.tag.slice(1, -1), shadow: props.shadow === 'true' });
                }
            }
            if (ts.isJsxAttribute(node) && fields.has(node.name.text) && node.initializer) add(ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer, 'jsx-attribute');
            if (ts.isJsxText(node) && /[A-Za-z]/.test(node.text)) candidates.push({ file, line: line(node), kind: 'jsx-text', text: node.text.trim(), dynamic: false });
            ts.forEachChild(node, visit);
        }
        visit(sf);
    }
    return { parser: { name: 'TypeScript', version: ts.version }, candidates, identifiers, preferenceIds, shadowHosts, webviews, diagnostics, limits };
}
module.exports = { analyze };
if (require.main === module) {
    const [parser, input, output] = process.argv.slice(2);
    if (!parser || !input || !output) throw Error('Usage: node audit_ui_ast.cjs <typescript.js> <sources.json> <output.json>');
    fs.writeFileSync(output, JSON.stringify(analyze(require(require('node:path').resolve(parser)), JSON.parse(fs.readFileSync(input, 'utf8')))));
}
