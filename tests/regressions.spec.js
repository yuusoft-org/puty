import { expect, test, describe, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import {
  injectFunctions,
  parseYamlDocuments,
  runAssertions,
} from "../src/puty.js";
import {
  parseWithIncludes,
  processUndefined,
  traverseAllFiles,
} from "../src/utils.js";
import {
  createMockFunction,
  processMockReferences,
} from "../src/mockResolver.js";
import { putyPlugin } from "../src/vitest-plugin.js";

const tmpDirs = [];
const writeTmp = (name, content) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "puty-test-"));
  tmpDirs.push(dir);
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
};

afterAll(() => {
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("suite without exportName", () => {
  test("gets the default export, not the previous suite's function", () => {
    const defaultFn = () => "default";
    const add = () => "add";
    const config = injectFunctions(
      { default: defaultFn, add },
      {
        mocks: {},
        suites: [
          {
            name: "add",
            exportName: "add",
            mocks: {},
            cases: [{ name: "c", mocks: {} }],
          },
          { name: "other", mocks: {}, cases: [{ name: "c", mocks: {} }] },
        ],
      },
    );
    expect(config.suites[1].cases[0].functionUnderTest).toBe(defaultFn);
  });

  test("gets the root exportName, not the previous suite's function", () => {
    const rootFn = () => "root";
    const add = () => "add";
    const config = injectFunctions(
      { default: () => "default", root: rootFn, add },
      {
        exportName: "root",
        mocks: {},
        suites: [
          {
            name: "add",
            exportName: "add",
            mocks: {},
            cases: [{ name: "c", mocks: {} }],
          },
          { name: "other", mocks: {}, cases: [{ name: "c", mocks: {} }] },
        ],
      },
    );
    expect(config.suites[1].cases[0].functionUnderTest).toBe(rootFn);
  });
});

describe("runAssertions", () => {
  test("throws on an unsupported op instead of passing silently", async () => {
    await expect(
      runAssertions({ count: 5 }, [{ property: "count", op: "ne", value: 5 }]),
    ).rejects.toThrow(/Unsupported assertion op "ne"/);
  });

  test("throws on an assertion with neither property nor method", async () => {
    await expect(
      runAssertions({ count: 5 }, [{ op: "eq", value: 5 }]),
    ).rejects.toThrow(/property.*method/);
  });

  test("eq still passes and fails as before", async () => {
    await runAssertions({ count: 5 }, [
      { property: "count", op: "eq", value: 5 },
    ]);
    await expect(
      runAssertions({ count: 5 }, [{ property: "count", op: "eq", value: 6 }]),
    ).rejects.toThrow();
  });
});

describe("empty and orphan documents", () => {
  const trailing =
    "file: ./m.js\ngroup: g\n---\nsuite: add\nexportName: add\n" +
    "---\ncase: c\nin: [1]\nout: 1\n---\n";
  const orphan = "file: ./m.js\ngroup: g\n---\ncase: orphan\nin: [1]\nout: 1\n";

  test("trailing --- does not crash parseYamlDocuments", () => {
    const config = parseYamlDocuments(trailing);
    expect(config.suites[0].cases).toHaveLength(1);
  });

  test("case before any suite throws in parseYamlDocuments", () => {
    expect(() => parseYamlDocuments(orphan)).toThrow(/before any suite/);
  });

  test("trailing --- does not crash parseWithIncludes", () => {
    const config = parseWithIncludes(writeTmp("trail.yaml", trailing));
    expect(config.suites[0].cases).toHaveLength(1);
  });

  test("case before any suite throws in parseWithIncludes", () => {
    expect(() => parseWithIncludes(writeTmp("orphan.yaml", orphan))).toThrow(
      /before any suite/,
    );
  });
});

describe("value transforms keep non-plain objects", () => {
  test("processUndefined keeps Date, RegExp and __proto__ keys", () => {
    const out = processUndefined({
      when: new Date(0),
      re: /x/,
      ["__proto__"]: { a: 1 },
      missing: "__undefined__",
    });
    expect(out.when).toBeInstanceOf(Date);
    expect(out.when.getTime()).toBe(0);
    expect(out.re).toBeInstanceOf(RegExp);
    expect(Object.hasOwn(out, "__proto__")).toBe(true);
    expect(out["__proto__"]).toEqual({ a: 1 });
    expect(out.missing).toBeUndefined();
  });

  test("processMockReferences keeps Date and __proto__ keys", () => {
    const out = processMockReferences(
      { when: new Date(0), ["__proto__"]: { a: 1 } },
      {},
    );
    expect(out.when).toBeInstanceOf(Date);
    expect(Object.hasOwn(out, "__proto__")).toBe(true);
  });

  test("mock arguments compare NaN and Date by value", () => {
    const nanMock = createMockFunction("f", {
      calls: [{ in: [NaN], out: 1 }],
    });
    expect(() => nanMock.mockFunction(NaN)).not.toThrow();

    const dateMock = createMockFunction("g", {
      calls: [{ in: [new Date(0)], out: 1 }],
    });
    expect(() => dateMock.mockFunction(new Date(999999))).toThrow(/Expected g/);
  });
});

describe("scalar in:", () => {
  const scalar =
    "file: ./m.js\ngroup: g\n---\nsuite: f\nexportName: f\n" +
    '---\ncase: c\nin: "abc"\nout: 1\n';

  test("throws in parseYamlDocuments instead of spreading characters", () => {
    expect(() => parseYamlDocuments(scalar)).toThrow(/"in" must be an array/);
  });

  test("throws in parseWithIncludes", () => {
    expect(() => parseWithIncludes(writeTmp("scalar.yaml", scalar))).toThrow(
      /"in" must be an array/,
    );
  });
});

describe("vitest plugin code generation", () => {
  test("path with a quote generates valid JavaScript", () => {
    const { code } = putyPlugin().transform("", "/tmp/it's here/x.test.yaml");
    expect(code).toContain(JSON.stringify("/tmp/it's here"));
    const file = writeTmp("generated.mjs", code);
    execFileSync(process.execPath, ["--check", file]);
  });
});

describe("traverseAllFiles", () => {
  test("a broken symlink does not stop discovery", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "puty-test-"));
    tmpDirs.push(dir);
    fs.writeFileSync(path.join(dir, "a.test.yaml"), "x: 1\n");
    try {
      fs.symlinkSync(
        path.join(dir, "missing-target"),
        path.join(dir, "broken.test.yaml"),
      );
    } catch {
      return; // platform without symlink permission
    }
    const found = traverseAllFiles(dir, [".test.yaml"]);
    expect(found).toEqual([path.join(dir, "a.test.yaml")]);
  });
});
