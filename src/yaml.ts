/**
 * Reads the subset of YAML that pnpm and yarn write into lockfiles: block maps and sequences, one-line flow
 * collections, quoted and plain scalars, block scalars, explicit keys and several documents in one file.
 * Scalars stay strings, except true, false and null. Anything else (anchors, tags, multi-line plain scalars) is an
 * error rather than a guess.
 */

export type YamlValue =
  string | boolean | null | YamlValue[] | { [key: string]: YamlValue };

export class YamlError extends Error {}

interface Line {
  number: number;
  indent: number;
  text: string;
}

export function parseYamlDocuments(source: string): YamlValue[] {
  const documents: YamlValue[] = [];
  let current: string[] = [];
  let start = 1;
  const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/);
  const flush = (): void => {
    const reader = new Reader(current, start);
    if (!reader.isEmpty()) documents.push(reader.read());
  };
  lines.forEach((line, index) => {
    if (/^(---|\.\.\.)\s*$/.test(line)) {
      flush();
      current = [];
      start = index + 2;
    } else current.push(line);
  });
  flush();
  return documents;
}

class Reader {
  private readonly lines: string[];
  private readonly firstNumber: number;
  private position = 0;

  constructor(lines: string[], firstNumber: number) {
    this.lines = lines;
    this.firstNumber = firstNumber;
  }

  isEmpty(): boolean {
    return this.peek() === undefined;
  }

  read(): YamlValue {
    const first = this.peek();
    if (!first) return null;
    const value = this.block(first.indent);
    const rest = this.peek();
    if (rest) throw this.fail(rest.number, "unexpected indentation");
    return value;
  }

  /** The next line with content, without consuming it. */
  private peek(): Line | undefined {
    while (this.position < this.lines.length) {
      const raw = this.lines[this.position] ?? "";
      const text = raw.trimStart();
      if (text !== "" && !text.startsWith("#")) {
        const indent = raw.length - text.length;
        const number = this.firstNumber + this.position;
        if (raw.slice(0, indent).includes("\t"))
          throw this.fail(number, "tab in indentation");
        return { number, indent, text: text.trimEnd() };
      }
      this.position++;
    }
    return undefined;
  }

  private fail(line: number, message: string): YamlError {
    return new YamlError(`line ${line}: ${message}`);
  }

  private block(indent: number): YamlValue {
    const line = this.peek();
    if (!line) return null;
    if (isSequenceItem(line.text)) return this.sequence(indent);
    if (line.text.startsWith("? ") || findKeyEnd(line.text) !== -1)
      return this.map(indent);
    this.position++;
    return this.inline(line.text, line.number);
  }

  private sequence(indent: number): YamlValue[] {
    const items: YamlValue[] = [];
    for (;;) {
      const line = this.peek();
      if (!line || line.indent !== indent || !isSequenceItem(line.text))
        return items;
      const rest = line.text.slice(1).trimStart();
      if (rest === "" || rest.startsWith("#")) {
        this.position++;
        const next = this.peek();
        items.push(
          next && next.indent > indent ? this.block(next.indent) : null,
        );
      } else {
        // The item continues on this line: read it as a block that starts where its text starts.
        const itemIndent = indent + line.text.length - rest.length;
        this.lines[this.position] = " ".repeat(itemIndent) + rest;
        const isBlock = isSequenceItem(rest) || findKeyEnd(rest) !== -1;
        if (isBlock) items.push(this.block(itemIndent));
        else {
          this.position++;
          items.push(this.value(rest, indent, line.number));
        }
      }
    }
  }

  private map(indent: number): { [key: string]: YamlValue } {
    const result: { [key: string]: YamlValue } = Object.create(null);
    for (;;) {
      const line = this.peek();
      if (!line || line.indent < indent) return result;
      if (line.indent > indent)
        throw this.fail(line.number, "unexpected indentation");
      let key: string;
      let rest: string;
      if (line.text.startsWith("? ")) {
        key = this.key(line.text.slice(2).trim(), line.number);
        this.position++;
        const next = this.peek();
        if (next?.indent !== indent || !/^:(\s|$)/.test(next.text)) {
          throw this.fail(line.number, "explicit key without a value");
        }
        rest = next.text.slice(1).trimStart();
        // ": name: value" starts a nested map on the same line.
        if (rest !== "" && findKeyEnd(rest) !== -1) {
          const nested = indent + next.text.length - rest.length;
          this.lines[this.position] = " ".repeat(nested) + rest;
          this.set(result, key, this.block(nested), line.number);
          continue;
        }
      } else {
        const end = findKeyEnd(line.text);
        if (end === -1) throw this.fail(line.number, `expected "key: value"`);
        key = this.key(line.text.slice(0, end).trimEnd(), line.number);
        rest = line.text.slice(end + 1).trimStart();
      }
      this.position++;
      this.set(result, key, this.value(rest, indent, line.number), line.number);
    }
  }

  private set(
    target: { [key: string]: YamlValue },
    key: string,
    value: YamlValue,
    line: number,
  ): void {
    if (key in target) throw this.fail(line, `duplicate key "${key}"`);
    target[key] = value;
  }

  private key(text: string, line: number): string {
    const value = new Flow(text, (message) => this.fail(line, message)).whole();
    if (typeof value === "string") return value;
    // true, false and null are ordinary package names.
    return text;
  }

  /** The value after "key:" or "- ", which may continue on the following, deeper lines. */
  private value(rest: string, indent: number, line: number): YamlValue {
    if (rest === "" || rest.startsWith("#")) {
      const next = this.peek();
      if (!next) return null;
      if (next.indent > indent) return this.block(next.indent);
      // A sequence may sit at the indentation of its key.
      if (next.indent === indent && isSequenceItem(next.text))
        return this.sequence(indent);
      return null;
    }
    const header = /^([|>])([+-]?)([1-9]?)([+-]?)(\s+#.*)?$/.exec(rest);
    if (header) {
      return this.blockScalar(
        header[1] === ">",
        header[2] || header[4] || "",
        header[3] ? indent + Number(header[3]) : undefined,
        indent,
      );
    }
    const value = this.inline(rest, line);
    const next = this.peek();
    if (next && next.indent > indent)
      throw this.fail(next.number, "unexpected continuation line");
    return value;
  }

  private inline(text: string, line: number): YamlValue {
    return new Flow(text, (message) => this.fail(line, message)).whole();
  }

  private blockScalar(
    folded: boolean,
    chomp: string,
    fixedIndent: number | undefined,
    parentIndent: number,
  ): string {
    const lines: string[] = [];
    let indent = fixedIndent;
    while (this.position < this.lines.length) {
      const raw = this.lines[this.position] ?? "";
      const width = raw.length - raw.trimStart().length;
      if (raw.trim() === "")
        lines.push(indent === undefined ? "" : raw.slice(indent));
      else {
        indent ??= width;
        if (width < indent || indent <= parentIndent) break;
        lines.push(raw.slice(indent));
      }
      this.position++;
    }
    let trailing = 0;
    while (lines.length > 0 && lines.at(-1) === "") {
      lines.pop();
      trailing++;
    }
    const body = folded ? fold(lines) : lines.join("\n");
    if (chomp === "-" || (body === "" && chomp !== "+")) return body;
    return (
      body + "\n".repeat(chomp === "+" ? trailing + (body === "" ? 0 : 1) : 1)
    );
  }
}

function isSequenceItem(text: string): boolean {
  return text === "-" || text.startsWith("- ");
}

/** Folding turns single line breaks into spaces, but keeps those around indented lines. */
function fold(lines: string[]): string {
  let result = "";
  let blanks = 0;
  let previous: string | undefined;
  for (const line of lines) {
    if (line === "") {
      blanks++;
      continue;
    }
    if (previous === undefined) result = "\n".repeat(blanks);
    else if (/^\s/.test(line) || /^\s/.test(previous))
      result += "\n".repeat(blanks + 1);
    else result += blanks > 0 ? "\n".repeat(blanks) : " ";
    result += line;
    previous = line;
    blanks = 0;
  }
  return result;
}

/** Index of the colon that ends a mapping key, or -1. */
function findKeyEnd(text: string): number {
  let index = 0;
  const quote = text[0];
  if (quote === '"' || quote === "'") {
    index = 1;
    while (index < text.length) {
      if (quote === '"' && text[index] === "\\") index += 2;
      else if (text[index] === quote) {
        if (quote === "'" && text[index + 1] === "'") index += 2;
        else break;
      } else index++;
    }
    const rest = /^\s*:(?=\s|$)/.exec(text.slice(index + 1));
    return rest ? index + rest[0].length : -1;
  }
  if (quote === "{" || quote === "[") return -1;
  for (; index < text.length; index++) {
    if (text[index] === "#" && /\s/.test(text[index - 1] ?? "")) return -1;
    if (
      text[index] === ":" &&
      (index + 1 === text.length || /\s/.test(text[index + 1] ?? ""))
    ) {
      return index;
    }
  }
  return -1;
}

const ESCAPES: Record<string, string> = {
  "0": "\0",
  a: "\x07",
  b: "\b",
  t: "\t",
  n: "\n",
  v: "\v",
  f: "\f",
  r: "\r",
  e: "\x1b",
  " ": " ",
  '"': '"',
  "/": "/",
  "\\": "\\",
  N: "\x85",
  _: "\xa0",
  L: "\u2028",
  P: "\u2029",
};

/** Scalars and flow collections written on one line. */
class Flow {
  private readonly text: string;
  private readonly fail: (message: string) => YamlError;
  private at = 0;

  constructor(text: string, fail: (message: string) => YamlError) {
    this.text = text;
    this.fail = fail;
  }

  whole(): YamlValue {
    const first = this.text[0] ?? "";
    let value: YamlValue;
    if ("\"'{[".includes(first) && first !== "") {
      value = this.item();
      const rest = this.text.slice(this.at);
      if (!/^\s*$|^\s+#/.test(rest))
        throw this.fail(`unexpected text after the value: ${rest}`);
    } else value = this.scalar(this.text.replace(/\s+#.*$/, "").trim());
    return value;
  }

  private item(): YamlValue {
    const first = this.text[this.at];
    if (first === '"') return this.doubleQuoted();
    if (first === "'") return this.singleQuoted();
    if (first === "{") return this.map();
    if (first === "[") return this.list();
    return this.scalar(this.plain(false));
  }

  private scalar(text: string): YamlValue {
    if (/^[&*!|>%@`]/.test(text))
      throw this.fail(`unsupported YAML: ${text.slice(0, 40)}`);
    if (text === "true") return true;
    if (text === "false") return false;
    if (text === "" || text === "null" || text === "~") return null;
    return text;
  }

  private space(): void {
    while (this.text[this.at] === " " || this.text[this.at] === "\t") this.at++;
  }

  private plain(isKey: boolean): string {
    const start = this.at;
    for (; this.at < this.text.length; this.at++) {
      const char = this.text[this.at] ?? "";
      if (",{}[]".includes(char)) break;
      if (
        isKey &&
        char === ":" &&
        /^([\s,}\]]|$)/.test(this.text.slice(this.at + 1))
      )
        break;
    }
    return this.text.slice(start, this.at).trim();
  }

  private map(): YamlValue {
    const result: { [key: string]: YamlValue } = Object.create(null);
    this.at++;
    for (;;) {
      this.space();
      if (this.text[this.at] === "}") break;
      const first = this.text[this.at];
      const quoted = first === '"' || first === "'";
      const key = quoted ? String(this.item()) : this.plain(true);
      this.space();
      if (this.text[this.at] !== ":")
        throw this.fail("a flow map must close on the same line");
      this.at++;
      this.space();
      result[key] = this.item();
      this.space();
      if (this.text[this.at] === ",") this.at++;
      else if (this.text[this.at] !== "}") {
        throw this.fail("a flow map must close on the same line");
      }
    }
    this.at++;
    return result;
  }

  private list(): YamlValue {
    const result: YamlValue[] = [];
    this.at++;
    for (;;) {
      this.space();
      if (this.text[this.at] === "]") break;
      result.push(this.item());
      this.space();
      if (this.text[this.at] === ",") this.at++;
      else if (this.text[this.at] !== "]") {
        throw this.fail("a flow list must close on the same line");
      }
    }
    this.at++;
    return result;
  }

  private singleQuoted(): string {
    let result = "";
    for (this.at++; this.at < this.text.length; this.at++) {
      if (this.text[this.at] !== "'") result += this.text[this.at];
      else if (this.text[this.at + 1] === "'") {
        result += "'";
        this.at++;
      } else {
        this.at++;
        return result;
      }
    }
    throw this.fail("a quoted string must close on the same line");
  }

  private doubleQuoted(): string {
    let result = "";
    for (this.at++; this.at < this.text.length; this.at++) {
      const char = this.text[this.at] ?? "";
      if (char === '"') {
        this.at++;
        return result;
      }
      if (char !== "\\") {
        result += char;
        continue;
      }
      this.at++;
      const code = this.text[this.at] ?? "";
      const width = { x: 2, u: 4, U: 8 }[code];
      if (width) {
        const digits = this.text.slice(this.at + 1, this.at + 1 + width);
        if (!/^[\da-f]+$/i.test(digits) || digits.length !== width) {
          throw this.fail("bad escape in a quoted string");
        }
        const point = Number.parseInt(digits, 16);
        if (point > 0x10ffff) throw this.fail("bad escape in a quoted string");
        result += String.fromCodePoint(point);
        this.at += width;
      } else {
        const plain = ESCAPES[code];
        if (plain === undefined)
          throw this.fail("bad escape in a quoted string");
        result += plain;
      }
    }
    throw this.fail("a quoted string must close on the same line");
  }
}
