'use strict';

/**
 * Find `debugger` statements in JavaScript and TypeScript source.
 *
 * This is a tokenizer, not a parser. It reads code, including the code inside
 * `${}` and JSX `{}`, and skips comments, strings, template text, regular
 * expressions and JSX text, so text that only mentions the word is not
 * reported. Its time grows in proportion to the source.
 */

const SPACE = /[^\S\r\n\u2028\u2029]+/y;
// Identifiers, keywords and numbers: word characters and everything outside ASCII except spaces.
const WORD = /[\w$\\\u00A1-\u167F\u1681-\u1FFF\u200B-\u2027\u202A-\u202E\u2030-\u205E\u2060-\u2FFF\u3001-\uFEFE\uFF00-\uFFFF]+/y;
const LINE_END = /[\r\n\u2028\u2029]/g;
const TEMPLATE_STOP = /\\[\s\S]|`|\$\{/g;
// A string up to its closing quote. A backslash continues it on the next line.
const STRING_BODY = {
  "'": /'[^'\\\r\n]*(?:\\(?:\r\n|[\s\S])[^'\\\r\n]*)*/y,
  '"': /"[^"\\\r\n]*(?:\\(?:\r\n|[\s\S])[^"\\\r\n]*)*/y
};
const REGEX = /\/(?:[^\\/[\r\n\u2028\u2029]|\\[^\r\n\u2028\u2029]|\[(?:[^\]\\\r\n\u2028\u2029]|\\[^\r\n\u2028\u2029])*\])+\//y;

const JSX_OPEN = /<\s*(?:([a-z_$\u00A1-\uFFFF][\w$.:\u00A1-\uFFFF-]*)|(?=>))/iy;
const JSX_CLOSE = /<\s*\/\s*([\w$.:\u00A1-\uFFFF-]*)\s*>/y;
const JSX_TYPE_ARGUMENTS = /<[^<>]{0,500}(?:<[^<>]{0,500}>[^<>]{0,500}){0,20}>/y;
const JSX_ATTRIBUTE = /[\w$.:\u00A1-\uFFFF-]+|=|"[^"]*"|'[^']*'/y;
const JSX_TEXT_STOP = /[<>{}]/g;

// Words after which `/` starts a regular expression and `{` starts an object.
const BEFORE_EXPRESSION = new Set('await case default delete extends in instanceof new of return throw typeof void yield'.split(' '));
const BEFORE_STATEMENT = new Set(['do', 'else']);
const BEFORE_CONDITION = new Set(['for', 'if', 'while', 'with']);
// The name or brace that must follow for these words to start a declaration.
const MEMBERS_FOLLOW = { class: /\s+[\w$]|\s*\{/y, interface: /[^\S\r\n]+[\w$]/y, enum: /[^\S\r\n]+[\w$]/y };

const VALUE = 'value';

/** Can a statement start after this token? `newLine` allows for a missing semicolon. */
function canStartStatement(previous, newLine) {
  if (previous === '' || ';{}):'.includes(previous) || BEFORE_STATEMENT.has(previous)) return true;
  if (!newLine) return false;
  // `void` ends a line as a TypeScript type.
  if (previous === 'return' || previous === 'yield' || previous === 'void') return true;
  return !'.,([=|&?#<*%^~'.includes(previous) && !BEFORE_EXPRESSION.has(previous);
}

/**
 * @param {string} source
 * @param {{jsx: boolean, templates: boolean}} syntax - Whether to read JSX and template literals
 * @returns {{offsets: number[], openTemplate: boolean}} Where each statement starts, and
 *   whether a template never closed, in which case `offsets` stops there
 */
function scan(source, syntax) {
  const offsets = [];
  // What encloses the current position, innermost last. `kind` is one of:
  // group, condition: parentheses; block, object, members: braces;
  // template: `${}`; tag, text, container: a JSX tag, its children, and `{}` in either.
  const frames = [];
  // The state before each JSX element that is not inside another one's markup.
  const jsxStarts = [];
  let jsxRetries = 4 * source.length;
  let position = 0;
  // The last token: '' at the start, VALUE, a word, or one punctuation character.
  let previous = '';
  let startsExpression = true;
  let newLine = true;
  // A `debugger` that could be a statement, until the next token decides.
  let candidate = -1;
  // The number of frames around a class, interface or enum whose `{` is still to come.
  let membersAt = -1;
  // Failed searches, kept so that they are not repeated: no comment closes after
  // `openCommentAt`, and no partner exists for a quote or slash inside its range.
  let openCommentAt = source.length;
  const unpaired = { "'": [0, 0], '"': [0, 0], '/': [0, 0] };

  const top = () => (frames.length ? frames[frames.length - 1].kind : '');
  const lineEndAhead = () => {
    LINE_END.lastIndex = position;
    return LINE_END.test(source) ? LINE_END.lastIndex - 1 : source.length;
  };
  const match = pattern => {
    pattern.lastIndex = position;
    const found = pattern.exec(source);
    if (found) position = pattern.lastIndex;
    return found;
  };
  const token = (text, expressionNext) => {
    if (candidate !== -1) {
      if (text === ';' || text === '}' || (newLine && text !== ':')) offsets.push(candidate);
      candidate = -1;
    }
    previous = text;
    startsExpression = expressionNext;
    newLine = false;
  };
  /** Read template text up to its end or to `${`, which nests code in it. */
  const readTemplate = () => {
    TEMPLATE_STOP.lastIndex = position;
    let stop;
    do stop = TEMPLATE_STOP.exec(source); while (stop && stop[0][0] === '\\');
    if (!stop) return false;
    position = TEMPLATE_STOP.lastIndex;
    if (stop[0] === '`') {
      token(VALUE, false);
    } else {
      frames.push({ kind: 'template' });
      token('(', true);
    }
    return true;
  };
  /** Read a comment if one starts here. */
  const readComment = () => {
    if (source.startsWith('//', position) || source.startsWith('<!--', position) || (newLine && source.startsWith('-->', position))) {
      position = lineEndAhead();
      return true;
    }
    if (position >= openCommentAt || !source.startsWith('/*', position)) return false;
    const end = source.indexOf('*/', position + 2);
    if (end === -1) {
      openCommentAt = position;
      return false;
    }
    if (/[\r\n\u2028\u2029]/.test(source.slice(position, end))) newLine = true;
    position = end + 2;
    return true;
  };

  /** Read `<name`. The rest of the tag is read by `readJsx`. */
  const openTag = () => {
    const open = match(JSX_OPEN);
    if (!open) return false;
    if (source[position] === '<' && !match(JSX_TYPE_ARGUMENTS)) return false;
    frames.push({ kind: 'tag', name: open[1] || '' });
    return true;
  };
  const closeElement = () => {
    frames.pop();
    if (top() === 'tag' || top() === 'text') return;
    jsxStarts.pop();
    token(VALUE, false);
  };
  const openContainer = () => {
    position += 1;
    frames.push({ kind: 'container' });
    token('(', true);
  };
  const startJsx = () => {
    const start = { position, previous, startsExpression, newLine, candidate, membersAt, frames: frames.length, offsets: offsets.length };
    if (!openTag()) {
      position = start.position;
      return false;
    }
    jsxStarts.push(start);
    token('<', true);
    return true;
  };
  /**
   * The last `<` that looked like JSX was not, so go back and read it as an operator.
   * When the retries are used up, go back to the first one and stop reading JSX.
   */
  const undoJsx = () => {
    jsxRetries -= position - jsxStarts[jsxStarts.length - 1].position;
    if (jsxRetries <= 0) jsxStarts.length = 1;
    const start = jsxStarts.pop();
    ({ position, previous, startsExpression, newLine, candidate, membersAt } = start);
    frames.length = start.frames;
    offsets.length = start.offsets;
    position += 1;
    token('<', true);
  };
  /** Read the next part of a JSX tag or of its children. False means that this is not JSX. */
  const readJsx = () => {
    const frame = frames[frames.length - 1];
    if (frame.kind === 'text') {
      JSX_TEXT_STOP.lastIndex = position;
      const stop = JSX_TEXT_STOP.exec(source);
      if (!stop) {
        position = source.length;
        return false;
      }
      position = stop.index;
      if (stop[0] === '{') {
        openContainer();
        return true;
      }
      // JSX text cannot contain `>` or `}`, so this was a type parameter list.
      if (stop[0] !== '<') return false;
      const close = match(JSX_CLOSE);
      if (!close) return openTag();
      if (close[1] !== frame.name) return false;
      closeElement();
      return true;
    }
    match(/\s+/y);
    if (readComment()) return true;
    if (source.startsWith('/>', position)) {
      position += 2;
      closeElement();
      return true;
    }
    if (source[position] === '>') {
      position += 1;
      frame.kind = 'text';
      return true;
    }
    if (source[position] === '{') {
      openContainer();
      return true;
    }
    if (source[position] === '<') return openTag();
    return match(JSX_ATTRIBUTE) !== null;
  };
  /** Read a string or regular expression if one starts here and has an end. */
  const readQuoted = ch => {
    const start = position;
    if (start >= unpaired[ch][0] && start < unpaired[ch][1]) return false;
    if (ch === '/') {
      if (match(REGEX)) return true;
      unpaired[ch] = [start, lineEndAhead()];
      return false;
    }
    match(STRING_BODY[ch]);
    if (source[position] === ch) {
      position += 1;
      return true;
    }
    unpaired[ch] = [start, position];
    position = start;
    return false;
  };

  if (source.startsWith('#!')) position = lineEndAhead();
  while (position < source.length || jsxStarts.length > 0) {
    if (position >= source.length) {
      undoJsx();
      continue;
    }
    if (top() === 'tag' || top() === 'text') {
      if (!readJsx()) undoJsx();
      continue;
    }

    const ch = source[position];
    if (ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029') {
      newLine = true;
      position += 1;
      continue;
    }
    if (match(SPACE) || readComment()) continue;

    const start = position;
    const word = match(WORD)?.[0];
    if (word) {
      const isProperty = previous === '.';
      const isCandidate = word === 'debugger' && canStartStatement(previous, newLine) && top() !== 'members';
      if (!isProperty && Object.hasOwn(MEMBERS_FOLLOW, word)) {
        MEMBERS_FOLLOW[word].lastIndex = position;
        if (MEMBERS_FOLLOW[word].test(source)) membersAt = frames.length;
      }
      // `for await (` is still a loop header.
      if (word === 'await' && previous === 'for') continue;
      token(isProperty ? VALUE : word, !isProperty && (BEFORE_EXPRESSION.has(word) || BEFORE_STATEMENT.has(word)));
      if (isCandidate) candidate = start;
      continue;
    }

    if (ch === '`' && syntax.templates) {
      token(VALUE, false);
      position += 1;
      if (readTemplate()) continue;
      if (jsxStarts.length === 0) return { offsets, openTemplate: true };
      position = source.length;
      continue;
    }
    if (ch === '<' && startsExpression && syntax.jsx && jsxRetries > 0 && startJsx()) continue;
    if ((ch === '"' || ch === "'" || (ch === '/' && startsExpression)) && readQuoted(ch)) {
      token(VALUE, false);
      continue;
    }

    position += 1;
    if ((ch === '+' || ch === '-') && source[position] === ch) {
      // After a value this is a postfix operator, so the value goes on.
      position += 1;
      token(startsExpression ? ch : VALUE, startsExpression);
    } else if (ch === '!' && !startsExpression && !newLine && source[position] !== '=') {
      // TypeScript's non-null assertion, which is also postfix.
      token(VALUE, false);
    } else if (ch === '(') {
      frames.push({ kind: BEFORE_CONDITION.has(previous) ? 'condition' : 'group' });
      token(ch, true);
    } else if (ch === ')') {
      const isGroup = top() === 'condition' || top() === 'group';
      token(ch, isGroup && frames.pop().kind === 'condition');
    } else if (ch === '{') {
      // `void {` is a TypeScript return type before a function body.
      const isBlock = !startsExpression || ';{}):>'.includes(previous) || BEFORE_STATEMENT.has(previous) || previous === 'void';
      const isMembers = membersAt === frames.length;
      if (isMembers) membersAt = -1;
      frames.push({ kind: isMembers ? 'members' : isBlock ? 'block' : 'object' });
      token(ch, true);
    } else if (ch === '}') {
      while (top() === 'condition' || top() === 'group') frames.pop();
      const kind = frames.pop()?.kind;
      token(ch, kind === 'block' || kind === 'members');
      if (kind === 'template' && !readTemplate()) {
        if (jsxStarts.length === 0) return { offsets, openTemplate: true };
        position = source.length;
      }
    } else {
      token(ch, ch !== ']');
    }
  }
  // The end of the source also ends a statement.
  if (candidate !== -1) offsets.push(candidate);
  return { offsets, openTemplate: false };
}

/**
 * @param {string} source
 * @param {{jsx?: boolean}} [options] - Set `jsx` to false for `.ts` files, where `<T>value` is a type assertion
 * @returns {Set<number>} Line numbers from 1, counting only `\n` as a line break
 */
function findDebuggerLines(source, { jsx = true } = {}) {
  const lines = new Set();
  if (!source.includes('debugger')) return lines;
  let result = scan(source, { jsx, templates: true });
  // Code that parses closes every template. Otherwise read backticks as plain
  // characters, so that a stray one does not hide the rest of the file.
  if (result.openTemplate) result = scan(source, { jsx, templates: false });

  let line = 1;
  let lineEnd = source.indexOf('\n');
  for (const offset of result.offsets) {
    while (lineEnd !== -1 && lineEnd < offset) {
      line += 1;
      lineEnd = source.indexOf('\n', lineEnd + 1);
    }
    lines.add(line);
  }
  return lines;
}

module.exports = { findDebuggerLines };
