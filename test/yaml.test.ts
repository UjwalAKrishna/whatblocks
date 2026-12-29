import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, test } from "node:test";
import { parseAllDocuments, type ScalarTag, stringify } from "yaml";
import { parseYamlDocuments, YamlError } from "../src/yaml.ts";

/** The same choice as the reader under test: every scalar is a string except true, false and null. */
const tags = (): ScalarTag[] => [
  {
    identify: (value) => typeof value === "boolean",
    default: true,
    tag: "tag:yaml.org,2002:bool",
    test: /^(?:true|false)$/,
    resolve: (text) => text === "true",
  },
  {
    identify: (value) => value === null,
    default: true,
    tag: "tag:yaml.org,2002:null",
    test: /^(?:null|~)?$/,
    resolve: () => null,
  },
];

function reference(text: string): unknown[] {
  const documents = parseAllDocuments(text, {
    schema: "failsafe",
    customTags: (base) => [...base, ...tags()],
  });
  assert.ok(Array.isArray(documents));
  return documents.map((document) => {
    assert.deepEqual(document.errors, []);
    return document.toJS({ maxAliasCount: -1 });
  });
}

const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

function same(text: string): void {
  assert.deepEqual(plain(parseYamlDocuments(text)), plain(reference(text)));
}

describe("agrees with the yaml package", () => {
  for (const name of [
    "pnpm-v5.yaml",
    "pnpm-v6.yaml",
    "pnpm-v9.yaml",
    "yarn-v8.lock",
  ]) {
    test(name, async () => {
      same(
        await readFile(new URL(`fixtures/${name}`, import.meta.url), "utf8"),
      );
    });
  }

  const samples: Record<string, string> = {
    "scalars stay strings":
      "a: 1.0\nb: 5.40\nc: 0x10\nd: 2020-01-01\ne: true\nf: ~\ng:\n",
    quotes: `a: 'it''s'\nb: "tab\\t \\u00e9 \\x41 \\\\ \\" \\/"\n'c d': "x: y # z"\n"e\\"f": 1\n`,
    comments: "# top\na: b # note\nc: d#e\nf: # none\n  g: h\n",
    "colons and urls": "a: https://example.com:80/x\n'b:c': d:e\nf@npm:^1: g\n",
    "flow collections": `a: {b: '>=1', 'c d': [x, "y, z", {e: f}], g: null }\nh: []\ni: {}\n`,
    sequences:
      "a:\n- 1\n- b: 2\n  c: 3\n-\n  - x\n  - y\nd:\n  - e: f\n  - - 1\n    - 2\n",
    "block scalars":
      "a: |\n  one\n    two\n\n  three\n\nb: |-\n  x\n\n\nc: >\n  f\n  g\n\n  h\n   i\n  j\nd: |+\n  k\n\ne: >-\n\n  l\n",
    "explicit keys": `? ${"k".repeat(200)}\n: a: 1\n  b: 2\n? 'q r'\n: v\nz: 1\n`,
    "windows line ends": "a:\r\n  b: c\r\n  d: |\r\n    e\r\n    f\r\n",
    documents: "---\na: 1\n---\nb: 2\n...\n",
  };
  for (const [name, text] of Object.entries(samples))
    test(name, () => same(text));

  test("generated documents", () => {
    // A fixed linear congruential generator, so a failure can be repeated.
    let seed = 20261228;
    const next = (limit: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * limit);
    };
    const pieces = [
      "a",
      "@s/p",
      "1.0.0",
      "^18 || ^19",
      ">=1 <2",
      "*",
      "x: y",
      "#h",
      " # c",
      "'",
      '"',
    ];
    pieces.push(
      "\\",
      "true",
      "null",
      "~",
      "-",
      "- q",
      "? z",
      "{",
      "[x]",
      ",",
      "é",
      "\t",
      "%",
      "&a",
      "!",
    );
    const word = (): string =>
      Array.from(
        { length: 1 + next(3) },
        () => pieces[next(pieces.length)],
      ).join("");
    const value = (depth: number): unknown => {
      const kind = depth === 0 ? 0 : next(4);
      if (kind === 1)
        return Array.from({ length: next(4) }, () => value(depth - 1));
      if (kind >= 2) {
        return Object.fromEntries(
          Array.from({ length: next(5) }, () => [
            `${word()}k`,
            value(depth - 1),
          ]),
        );
      }
      return word();
    };
    for (let round = 0; round < 3000; round++) {
      const data = { root: value(4) };
      const text = stringify(data, {
        lineWidth: 0,
        schema: "failsafe",
        defaultStringType: next(2) ? "PLAIN" : "QUOTE_DOUBLE",
        customTags: (base) => [...base, ...tags()],
      });
      assert.deepEqual(plain(parseYamlDocuments(text)), [plain(data)], text);
    }
  });
});

describe("refuses what it does not understand", () => {
  const cases: Record<string, string> = {
    anchor: "a: &x 1\n",
    alias: "a: *x\n",
    tag: "a: !!str 1\n",
    "multi-line plain scalar": "a: one\n  two\n",
    "multi-line flow map": "a: {b: 1,\n  c: 2}\n",
    "unclosed quote": "a: 'b\n",
    "text after a quote": "a: 'b' c\n",
    "bad escape": 'a: "\\q"\n',
    "duplicate key": "a: 1\na: 2\n",
    "tab indentation": "a:\n\tb: 1\n",
    "wrong indentation": "a: 1\n   b: 2\n",
    "line without a key": "a: 1\nb\n",
  };
  for (const [name, text] of Object.entries(cases)) {
    test(name, () => assert.throws(() => parseYamlDocuments(text), YamlError));
  }

  test("errors name the line in the file", () => {
    assert.throws(
      () => parseYamlDocuments("---\na: 1\n---\nb: 1\nc: *x\n"),
      /^YamlError: line 5:|line 5:/,
    );
  });
});

test("a key called __proto__ is only a key", () => {
  const [value] = parseYamlDocuments("__proto__:\n  polluted: yes\n");
  assert.deepEqual(Object.keys(value as object), ["__proto__"]);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});
