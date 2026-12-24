/**
 * Start-up benchmark: what a test file pays before its first values. Every
 * sample is a fresh process, as test runners start one per file.
 *
 *   node bench/startup.ts [rounds] [entry…]
 *
 * An entry is a built or an unbuilt module of any version (default: the built
 * ones of `dist`, then `mod.ts`). Each is run by node and by bun, in turn, so
 * that a drift of the machine hits them all. Prints `minimum / median`, in ms:
 * compare the minimums, the median tells how noisy the machine was.
 *
 * Valibot is loaded beforehand: the tests need it whatever makes their data.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { relative } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { benchCases } from "./schemas.ts";

const STEPS = ["import", "generator", "1st value", "10th value", "total"];
const script = fileURLToPath(import.meta.url);

/** One sample: the duration of each step, in ms. */
async function sample(entry: string): Promise<number[]> {
  const schema = benchCases((() => undefined) as any)
    .find(({ name }) => name === "realistic user")!
    .schema();
  const marks = [performance.now()];
  const mark = () => marks.push(performance.now());
  const { createMockGenerator } = (await import(
    pathToFileURL(entry).href
  )) as typeof import("../mod.ts");
  mark();
  const generator = createMockGenerator(schema, { faker: { seed: 42 } });
  mark();
  generator.generate();
  mark();
  for (let i = 2; i < 10; i++) generator.generate();
  mark();
  generator.generate();
  mark();
  const lap = (i: number) => marks[i]! - marks[i - 1]!;
  return [lap(1), lap(2), lap(3), lap(5), marks[5]! - marks[0]!];
}

function main(args: string[]): void {
  const rounds = Number(args[0] ?? 15);
  const local = (path: string) =>
    fileURLToPath(new URL(`../${path}`, import.meta.url));
  const entries =
    args.length > 1
      ? args.slice(1)
      : ["dist/core.js", "dist/mod.js", "mod.ts"].map(local).filter(existsSync);
  const runs = ["node", "bun"]
    .filter((runtime) => !spawnSync(runtime, ["--version"]).error)
    .flatMap((runtime) =>
      entries.map((entry) => ({ runtime, entry, samples: [] as number[][] })),
    );
  for (let round = 0; round < rounds; round++) {
    // Reversed every other round, for the same reason they are interleaved.
    for (const { runtime, entry, samples } of round % 2
      ? runs.toReversed()
      : runs) {
      const { status, stdout, stderr } = spawnSync(
        runtime,
        [script, "--sample", entry],
        { encoding: "utf8" },
      );
      if (status !== 0) throw new Error(`${runtime} ${entry}: ${stderr}`);
      samples.push(JSON.parse(stdout));
    }
  }
  const shown = (entry: string) => relative(process.cwd(), entry);
  const label = Math.max(...entries.map((entry) => shown(entry).length)) + 6;
  const print = (name: string, cells: string[]) =>
    console.log(
      name.padEnd(label) + cells.map((cell) => cell.padStart(16)).join(""),
    );
  print(`${rounds} rounds, ms`, STEPS);
  for (const { runtime, entry, samples } of runs) {
    print(
      `${runtime.padEnd(5)}${shown(entry)}`,
      STEPS.map((_, step) => {
        const times = samples.map((times) => times[step]!);
        times.sort((a, b) => a - b);
        const median = times[times.length >> 1]!;
        return `${times[0]!.toFixed(2)} / ${median.toFixed(2)}`;
      }),
    );
  }
}

const args = process.argv.slice(2);
if (args[0] === "--sample") {
  console.log(JSON.stringify(await sample(args[1]!)));
} else {
  main(args);
}
