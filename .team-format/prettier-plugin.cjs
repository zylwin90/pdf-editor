"use strict";
// This file is also copied into the target project as a standalone .cjs plugin.
// Keep runtime dependencies limited to the project's pinned Prettier package.
const babel = require("prettier/plugins/babel");
const typescript = require("prettier/plugins/typescript");
function callable(node) {
    if (!node)
        return false;
    if ([
        'TSAsExpression',
        'TSSatisfiesExpression',
        'ParenthesizedExpression',
        'TSNonNullExpression',
    ].includes(node.type))
        return callable(node.expression);
    return node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression';
}
function functionItem(node) {
    if (node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration')
        return !!node.declaration && functionItem(node.declaration);
    if (node.type === 'FunctionDeclaration')
        return !!node.body;
    if (node.type === 'VariableDeclaration')
        return (node.declarations.length > 0 &&
            node.declarations.every((declaration) => callable(declaration.init)));
    if (['ClassMethod', 'ClassPrivateMethod', 'ObjectMethod'].includes(node.type))
        return !!node.body;
    if (node.type === 'MethodDefinition')
        return !!node.value?.body;
    if ([
        'Property',
        'ObjectProperty',
        'ClassProperty',
        'ClassPrivateProperty',
        'PropertyDefinition',
    ].includes(node.type))
        return callable(node.value);
    return false;
}
function separateFunctions(source, parser, options) {
    const ast = parser.parse(source, options);
    const comments = (ast.comments ?? []).filter((comment) => String(comment.value).trim() === 'prettier-ignore');
    const insertions = new Set();
    const visited = new WeakSet();
    function ignored(node) {
        const start = parser.locStart(node);
        return comments.some((comment) => String(comment.value).trim() === 'prettier-ignore' &&
            parser.locEnd(comment) <= start &&
            /^\s*$/.test(source.slice(parser.locEnd(comment), start)));
    }
    function siblings(nodes) {
        for (let index = 1; index < nodes.length; index++) {
            const previous = nodes[index - 1];
            const current = nodes[index];
            if (!functionItem(previous) || !functionItem(current))
                continue;
            const end = parser.locEnd(previous);
            const start = parser.locStart(current);
            const gap = source.slice(end, start);
            const newline = gap.indexOf('\n');
            if (newline < 0) {
                // Add outside a trailing line comment; otherwise separate same-line items.
                insertions.add(end);
            }
            else {
                const remaining = gap.slice(newline + 1);
                if (!/^[\t ]*\r?\n/.test(remaining))
                    insertions.add(end + newline + 1);
            }
        }
    }
    function visit(node) {
        if (!node || typeof node !== 'object' || visited.has(node))
            return;
        visited.add(node);
        if (Array.isArray(node)) {
            for (const item of node)
                visit(item);
            return;
        }
        if (!node.type || ignored(node))
            return;
        if (['Program', 'BlockStatement', 'ClassBody'].includes(node.type) && Array.isArray(node.body))
            siblings(node.body);
        if (node.type === 'ObjectExpression')
            siblings(node.properties);
        for (const [key, value] of Object.entries(node)) {
            if (![
                'loc',
                'range',
                'tokens',
                'comments',
                'leadingComments',
                'trailingComments',
                'innerComments',
                'extra',
            ].includes(key))
                visit(value);
        }
    }
    visit(ast);
    for (const position of [...insertions].sort((left, right) => right - left)) {
        const newline = source.includes('\r\n') ? '\r\n' : '\n';
        const count = source[position - 1] === '\n' ? 1 : 2;
        source = source.slice(0, position) + newline.repeat(count) + source.slice(position);
    }
    return source;
}
function wrap(parser) {
    return {
        ...parser,
        preprocess(source, options) {
            const original = parser.preprocess ? parser.preprocess(source, options) : source;
            if (typeof original !== 'string')
                throw new Error('Team Format requires Prettier 3.6.2 synchronous parsers.');
            return separateFunctions(original, parser, options);
        },
    };
}
const parsers = {};
for (const name of ['babel', 'babel-ts', 'babel-flow'])
    parsers[name] = wrap(babel.parsers[name]);
parsers.typescript = wrap(typescript.parsers.typescript);
const plugin = { parsers };
module.exports = plugin;
