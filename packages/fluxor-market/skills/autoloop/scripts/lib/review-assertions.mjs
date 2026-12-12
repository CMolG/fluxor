// A deliberately small grammar: imports and top-level Node equality assertions.
// Anything else needs the implementer rather than a guessed assertion equivalence.
const unsupported = () => { throw new Error('Unsupported assertion semantics. Return this finding to the implementer.'); };
const literal = /^(?:-?\d+(?:\.\d+)?|true|false|null|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')$/;

function trivia(source, offset) {
  while (offset < source.length) {
    const rest = source.slice(offset);
    const match = /^(?:\s+|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)/.exec(rest);
    if (!match) break;
    offset += match[0].length;
  }
  return offset;
}

function argumentsAt(source, offset) {
  let start = offset, quote = null;
  const stack = [], args = [];
  for (; offset < source.length; offset++) {
    const c = source[offset];
    if (quote) {
      if (c === '\\') offset++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    // Template interpolation, regex literals and comments require a language parser.
    if (c === '`' || c === '/' || c === ';') unsupported();
    if ('([{'.includes(c)) stack.push(c);
    else if (')]}'.includes(c)) {
      if (c === ')' && stack.length === 0) {
        args.push(source.slice(start, offset).trim());
        return { args, offset: offset + 1 };
      }
      if ('([{'.indexOf(stack.pop()) !== ')]}'.indexOf(c)) unsupported();
    } else if (c === ',' && stack.length === 0) {
      args.push(source.slice(start, offset).trim());
      start = offset + 1;
    }
  }
  unsupported();
}

export function preserveLiteralAssertions(source) {
  let offset = 0, builtinAssert = false;
  while ((offset = trivia(source, offset)) < source.length) {
    const rest = source.slice(offset);
    const imported = /^import\s+(?:(?:[^;'"`]+\s+from\s*)?(['"])[^'"\n]+\1)\s*;/.exec(rest);
    if (imported) {
      builtinAssert ||= /^import\s+assert\s+from\s*(['"])node:assert(?:\/strict)?\1\s*;/.test(imported[0]);
      offset += imported[0].length;
      continue;
    }
    const call = /^assert\.(?:equal|strictEqual|deepEqual|deepStrictEqual)\s*\(/.exec(rest);
    if (!call || !builtinAssert) unsupported();
    const parsed = argumentsAt(source, offset + call[0].length);
    if (parsed.args.length < 2 || parsed.args.length > 3 || !literal.test(parsed.args[1]) ||
        (parsed.args.length === 3 && !literal.test(parsed.args[2]))) unsupported();
    offset = trivia(source, parsed.offset);
    if (source[offset] !== ';') unsupported();
    offset++;
  }
}
