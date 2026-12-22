'use strict';

const assert = require('assert');
const { findDebuggerLines } = require('../../scripts/lib/debugger-statements');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed += 1;
  } catch (error) {
    console.log(`  ✗ ${name}`);
    console.log(`    Error: ${error.message}`);
    failed += 1;
  }
}

const linesOf = (source, options) => [...findDebuggerLines(source, options)];

console.log('\nDebugger Statement Tests\n');

test('finds debugger wherever a statement can start', () => {
  for (const source of [
    'debugger', 'debugger;', 'debugger ;', '{debugger}', 'if (x) debugger;', 'else debugger;', 'do debugger; while (x)', '() => { debugger }',
    'a();debugger;b();', 'case 1: debugger;', 'label: debugger;', '/* why */ debugger; // here', 'debugger/* x */;', '\uFEFFdebugger;',
    'let s = "a"; debugger;', 'const r = /["\'`]/; debugger;', 'const r = /[/`]/g; debugger;', 'x = a / b; debugger; c / d;', 'if (x) /`/.test(y); debugger;',
    'x = `a${ { b: `}` }.b }c`; debugger;', 'x = `${() => { debugger; }}`', 'i++ / 2; debugger; "/";', '({}) / 2; debugger; "/";', 'a.return / 2; debugger; "/";',
    'x = {} / 2; debugger; y = "/";', 'const r = a! / b; debugger; c = d / e;', 'function f(): void {} /[/*]/.test(x); debugger; /* c */'
  ]) assert.deepStrictEqual(linesOf(source), [1], source);
});

test('finds debugger when line breaks stand in for semicolons', () => {
  for (const end of ['\n', '\r\n']) {
    for (const before of ['foo()', 'x = 1', 'i++', 'return', 'x = "a"', 'x = `a`', 'x = /a/g', 'x = [1]', 'let x: void', 'let x: Array<string>']) {
      assert.deepStrictEqual(linesOf(`${before}${end}debugger${end}bar()`), [2], JSON.stringify(before + end));
    }
  }
  for (const source of ['function f(): void {\ndebugger\n}', 'function* f() { yield\ndebugger\n}', 'export default /[/*]/;\ndebugger;',
    'async () => { for await (const x of y) /[/*]/.test(x);\ndebugger; }', 'const r = w! / 2, g = ["a/b", "c/*"];\ndebugger;']) {
    assert.deepStrictEqual(linesOf(source), [2], source);
  }
  for (const end of ['\r', '\u2028', '\u2029', '/*\r*/', '// x\r', '// x\u2028', '<!--\u2029']) {
    assert.deepStrictEqual(linesOf(`run()${end}debugger${end}run()`), [1], JSON.stringify(end));
  }
});

test('reads HTML-style comments as line comments', () => {
  assert.deepStrictEqual(linesOf('debugger<!-- comment'), [1]);
  assert.deepStrictEqual(linesOf('debugger <!-- comment\nrun()'), [1]);
  assert.deepStrictEqual(linesOf('<!-- debugger;\n--> debugger;\nrun()'), []);
  assert.deepStrictEqual(linesOf('--> ; debugger;'), []);
  assert.deepStrictEqual(linesOf('while (n --> 0) debugger;'), [1]);
});

test('ignores strings, templates, regular expressions and comments', () => {
  for (const source of [
    'const text = "example: debugger;"', "const text = 'a; debugger;'", '"\\"; debugger;"', '"a\\\n; debugger;"', '"a\\\r\n; debugger;"',
    '`a\n; debugger;\n`', '`${a}; debugger;`', '`\\`; debugger;`', '`${`; debugger;`}; debugger;`',
    '/; debugger;/.test(x)', 'x = /[/]; debugger;/', 'if (x) /; debugger;/.test(y)', 'return /; debugger;/', '{}\n/; debugger;/.test(x)',
    '// ; debugger;', '/* ; debugger; */', '/**\n * Example:\n * debugger;\n */', '#!/bin/node ; debugger;\nrun()',
    "'a\\\r\n; debugger;'", 'const h = total! / 2; log("usage; debugger;");', 'const r = w! / 2; // was: stop(); debugger;'
  ]) assert.deepStrictEqual(linesOf(source), [], source);
});

test('ignores property, member and longer names', () => {
  for (const source of [
    'const o = { debugger: true };', 'const o = {\n  debugger: true\n};', 'chrome.debugger.attach();', 'chrome\n  .debugger;', 'a?.debugger;', 'class A { #debugger; }',
    'class A { debugger() {} }', 'interface A { debugger?: boolean }', 'enum A { B, debugger }', 'export { x as debugger };', 'debuggerInfo;', 'my_debugger;', '$debugger;', 'd\u00E9debugger;',
    'class A {\n  debugger\n}', 'interface A {\n  debugger\n  name: string\n}', 'x =\ndebugger\n', 'typeof\ndebugger\n', 'if (a) {}\ndebugger\n: 1'
  ]) assert.deepStrictEqual(linesOf(source), [], source);
});

test('methods and static blocks inside a class are still code', () => {
  for (const source of ['class A { m() {\ndebugger\n} }', 'class A { static {\ndebugger\n} }', 'class A { m(): void {\ndebugger\n} }', 'x = class extends f({}) {}\ndebugger;']) {
    assert.deepStrictEqual(linesOf(source), [2], source);
  }
});

test('JSX text and attributes are not code', () => {
  for (const source of [
    '<p>\n  debugger\n</p>', '<p>\n  debugger;\n</p>;', '<a b="; debugger;" />', '<a b=\'\n;debugger;\n\' />', '<a><b>; debugger;</b>; debugger;</a>',
    '<div>\n  <input {...field} />{/* <br/>\n  debugger;\n  */}\n</div>;', '<p>It\'s</p>; log("run; debugger;");', '<a.b c-d:e="1">; debugger;</a.b>'
  ]) assert.deepStrictEqual(linesOf(source), [], source);
});

test('JSX does not hide later code', () => {
  for (const text of ["It's here", 'a ` b', '5" pipe', 'a / b', 'src/*', '// x', '"src/*"', '<b>x</b>', '<br />', '{x}', '{/* ` */}', '{sep ?? "/"}{"/*"}', '<X {...p} />', '<X y="/*" />']) {
    assert.deepStrictEqual(linesOf(`const a = <p>${text}</p>; debugger;\n<br />;\ndebugger;`), [1, 3], text);
    assert.deepStrictEqual(linesOf(`const a = <>${text}</>;\ndebugger;\nconst b = <p>${text}</p>;\ndebugger;`), [2, 4], text);
  }
  assert.deepStrictEqual(linesOf('<a></a>; debugger; <b></b>'), [1]);
  assert.deepStrictEqual(linesOf('<a b={() => {\n  debugger;\n}}>{() => {\n  debugger;\n}}</a>'), [2, 4]);
  assert.deepStrictEqual(linesOf('<A<string> b={1}>x</A>;\ndebugger;'), [2]);
});

test('a `<` that does not start JSX is read as an operator', () => {
  for (const source of ['f = <T,>(x: T) => x;\ndebugger;', 'f = <T extends X>(x: T) => {\ndebugger; }', 'x = <T>`a`;\ndebugger;', 'x = <T>(`a`);\ndebugger; /* c */', 'if (a < b) c > d;\ndebugger;']) {
    assert.deepStrictEqual(linesOf(source), [2], source);
  }
  assert.deepStrictEqual(linesOf('x = <T>y;\ndebugger;\nz = "</T>";', { jsx: false }), [2]);
});

test('a stray backtick does not hide the rest of the file', () => {
  assert.deepStrictEqual(linesOf('debugger;\n` oops\ndebugger;'), [1, 3]);
});

test('reports each line once and counts lines by newline', () => {
  assert.deepStrictEqual(linesOf('a\n\ndebugger; debugger;\r\n"\\\n";\ndebugger'), [3, 6]);
});

test('time grows in proportion to the input', () => {
  const units = ['\r', '\u2028', '\n', ' ', 'debugger\r', '/', "'", '"\\', "'\\'", '`', '`${', '<!--', '/*', '/* \r', '/[', '/\\', '{', '}', '(', 'a ', '\r/*x*/', '\\',
    '//\r', '//\u2028', '<!--\r', '\\"\\\n', '<', '=<a>', '=<a ', '<a>{', '<a b={', '=<a></a>', '`${<a>', '(<a>{`', '=<A<b>', 'class '];
  const time = source => {
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const started = process.hrtime.bigint();
      findDebuggerLines(source);
      best = Math.min(best, Number(process.hrtime.bigint() - started) / 1e6);
    }
    return best;
  };
  for (const unit of units) {
    const build = count => `${unit.repeat(count)}\nconst debuggerInfo = 1;`;
    time(build(1000));
    const early = time(build(1000));
    const small = time(build(8000));
    assert.ok(small < Math.max(early, 2) * 40, `${JSON.stringify(unit)}: ${early.toFixed(1)} ms, then ${small.toFixed(1)} ms`);
    const large = time(build(64000));
    // 8 times the input. Quadratic time would be 64 times, so 24 leaves room for noise.
    assert.ok(large < Math.max(small, 2) * 24, `${JSON.stringify(unit)}: ${small.toFixed(1)} ms, then ${large.toFixed(1)} ms`);
  }
});

console.log(`\nResults: Passed: ${passed}, Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
