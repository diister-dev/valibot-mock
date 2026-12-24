/**
 * Every TypeScript example of the README and of the entry points must type-check
 * against the library, and run. The examples are what users copy, and nothing
 * else notices when one names a function that does not exist.
 *
 * An example without any import is a fragment: it is given the imports its
 * text leaves out. One that has imports is taken as it is, so a forgotten
 * import fails.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { faker as french } from "@faker-js/faker/locale/fr";
import * as v from "valibot";
import { assert, assertEquals } from "./+assert.ts";
import * as core from "../core.ts";
import * as library from "../mod.ts";

const PACKAGE = "@diister/valibot-mock";
/** Draws are random: one lucky run proves little. */
const RUNS = 20;

const packageDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

/** On one line, so that line numbers in a failure stay those of the source. */
const FRAGMENT_IMPORTS = [
  'import * as v from "valibot";',
  `import { ${Object.keys(library).join(", ")} } from "${PACKAGE}";`,
  `import type { ResolveNode, SemanticGenerator, SemanticValue } from "${PACKAGE}";`,
  'import type { LocaleDefinition, Randomizer } from "@faker-js/faker";',
].join(" ");

/**
 * Appended to the README's copy of the options: it must have the same keys as
 * the real type, and each side must accept the other.
 */
const OPTIONS_CHECK = `
type RealOptions = import("${PACKAGE}").MockGeneratorOptions;
type Same<A, B> = [A, B] extends [B, A] ? true : false;
const sameOptions: Same<keyof MockGeneratorOptions, keyof RealOptions> = true;
const sameFaker: Same<
  keyof NonNullable<MockGeneratorOptions["faker"]>,
  keyof NonNullable<RealOptions["faker"]>
> = true;
const sameValues: Same<MockGeneratorOptions, RealOptions> = true;
`;

interface Example {
  /** `file:line` of the first line of code. */
  name: string;
  code: string;
}

function extractExamples(file: string, source: string): Example[] {
  const examples: Example[] = [];
  const lines = source.split(/\r?\n/);
  let block: { start: number; language: string; lines: string[] } | null = null;
  lines.forEach((line, index) => {
    if (block === null) {
      const language = line.match(/^```(.*)$/)?.[1];
      if (language !== undefined) {
        block = { start: index + 2, language: language.trim(), lines: [] };
      }
    } else if (/^```\s*$/.test(line)) {
      if (block.language === "ts" || block.language === "typescript") {
        examples.push({
          name: `${file}:${block.start}`,
          code: block.lines.join("\n"),
        });
      }
      block = null;
    } else {
      block.lines.push(line);
    }
  });
  assert(block === null, `${file}: a code block is not closed`);
  return examples;
}

function complete(code: string): string {
  const fragment = !/^import\s/m.test(code);
  const checked = code.includes("interface MockGeneratorOptions")
    ? code + OPTIONS_CHECK
    : code;
  return `${fragment ? `${FRAGMENT_IMPORTS} ` : ""}${checked}\nexport {};\n`;
}

const readme = readFileSync(
  path.join(packageDir, "..", "README.md"),
  "utf8",
).replaceAll("\r\n", "\n");

// Comment markers are blanked rather than removed, to keep line numbers.
const docsOf = (file: string) =>
  readFileSync(path.join(packageDir, file), "utf8").replace(/^ \* ?/gm, "");

const examples = [
  ...extractExamples("README.md", readme),
  ...extractExamples("mod.ts", docsOf("mod.ts")),
  ...["core.ts", "src/generator.ts", "src/types.ts", "src/fake.ts"].flatMap(
    (file) => extractExamples(file, docsOf(file)),
  ),
];

/** One program for all the examples, which exist in memory only. */
function typeCheck(): Map<string, string[]> {
  const configPath = path.join(packageDir, "tsconfig.json");
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const { options } = ts.convertCompilerOptionsFromJson(
    config.config.compilerOptions,
    packageDir,
  );
  const files = new Map(
    examples.map((example, index) => [
      // Inside the package, so that `valibot` resolves to its own copy.
      path.join(packageDir, `example-${index}.ts`).replaceAll("\\", "/"),
      example,
    ]),
  );
  const compilerOptions: ts.CompilerOptions = {
    ...options,
    noEmit: true,
    types: [],
    noUnusedLocals: false,
    noUnusedParameters: false,
    paths: {
      [PACKAGE]: [path.join(packageDir, "mod.ts")],
      [`${PACKAGE}/core`]: [path.join(packageDir, "core.ts")],
    },
  };
  const host = ts.createCompilerHost(compilerOptions);
  const { fileExists, readFile, getSourceFile } = host;
  const virtual = (fileName: string) => {
    const example = files.get(fileName);
    return example && complete(example.code);
  };
  host.fileExists = (name) => files.has(name) || fileExists.call(host, name);
  host.readFile = (name) => virtual(name) ?? readFile.call(host, name);
  host.getSourceFile = (name, languageVersion, ...rest) => {
    const code = virtual(name);
    return code === undefined
      ? getSourceFile.call(host, name, languageVersion, ...rest)
      : ts.createSourceFile(name, code, languageVersion);
  };

  const program = ts.createProgram([...files.keys()], compilerOptions, host);
  const problems = new Map<string, string[]>();
  for (const [fileName, example] of files) {
    const file = program.getSourceFile(fileName);
    const diagnostics = [
      ...program.getSyntacticDiagnostics(file),
      ...program.getSemanticDiagnostics(file),
    ];
    problems.set(
      example.name,
      diagnostics.map((diagnostic) => {
        const text = ts.flattenDiagnosticMessageText(
          diagnostic.messageText,
          "\n",
        );
        const line =
          file && diagnostic.start !== undefined
            ? file.getLineAndCharacterOfPosition(diagnostic.start).line + 1
            : 0;
        return `line ${line} of the example: ${text}`;
      }),
    );
  }
  return problems;
}

/**
 * Runs an example as a CommonJS function body, the one form all three runtimes
 * can evaluate without a file on disk or a loader.
 */
function run(example: Example): void {
  const { outputText } = ts.transpileModule(complete(example.code), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  });
  const modules: Record<string, unknown> = {
    valibot: v,
    [PACKAGE]: library,
    [`${PACKAGE}/core`]: core,
    "@faker-js/faker/locale/fr": { faker: french },
  };
  const requireModule = (name: string) => {
    assert(name in modules, `unexpected import of "${name}"`);
    return modules[name];
  };
  const silent = { log: () => {} };
  new Function("require", "exports", "console", outputText)(
    requireModule,
    {},
    silent,
  );
}

test("examples are found in every source", () => {
  for (const file of ["README.md", "mod.ts", "core.ts"]) {
    assert(
      examples.some((example) => example.name.startsWith(`${file}:`)),
      `no example found in ${file}`,
    );
  }
});

const problems = typeCheck();

for (const example of examples) {
  test(`${example.name} type-checks`, () => {
    assertEquals(problems.get(example.name), []);
  });

  test(`${example.name} runs`, () => {
    for (let i = 0; i < RUNS; i++) run(example);
  });
}

test("the README lists exactly the exported locales", () => {
  const listed = readme.match(/^`locales`: ([\w, \n]+)\./m)?.[1];
  assertEquals(listed?.split(/,\s+/), Object.keys(library.locales));
});

test("the links within the README lead to one of its headings", () => {
  const anchors = [...readme.matchAll(/^#+ (.*)$/gm)].map(([, heading]) =>
    heading!
      .toLowerCase()
      .replace(/[^\p{L}\d\s-]/gu, "")
      .replaceAll(" ", "-"),
  );
  const targets = [...readme.matchAll(/\]\(#([^)]+)\)/g)].map(
    (match) => match[1]!,
  );
  assert(targets.length > 0, "no link found");
  assertEquals(
    targets.filter((target) => !anchors.includes(target)),
    [],
  );
});
