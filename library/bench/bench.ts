/**
 * Generation-speed benchmark. No dependency; runs unbuilt under both runtimes:
 *
 *   bun bench/bench.ts [name filter…]
 *   node bench/bench.ts [name filter…]
 *
 * Every sample generates the same values (fixed seed, fixed count), so the
 * MINIMUM over samples is meaningful and is the figure to compare between two
 * versions; the median tells how noisy the machine was.
 *
 * Environment: BENCH_MS (time budget per case, default 600), BENCH_JSON=1
 * (one JSON line instead of the table), BENCH_LIB (path of another mod.ts, to
 * compare two versions with the same script).
 */
import { performance } from "node:perf_hooks";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { benchCases } from "./schemas.ts";

const target = process.env["BENCH_LIB"];
const lib = (await import(
  target
    ? pathToFileURL(target).href
    : new URL("../mod.ts", import.meta.url).href
)) as typeof import("../mod.ts");
const { createMockGenerator, fake, SKIP } = lib;

const budget = Number(process.env["BENCH_MS"] ?? 600);
const filters = process.argv.slice(2).map((arg) => arg.toLowerCase());
const SEED = 42;

interface Row {
  name: string;
  /** µs per value. */
  min: number;
  median: number;
  /** Schema nodes visited per value. */
  nodes: number;
}

/** Runs `sample` (which returns its own duration, in ms) for the budget. */
function measure(sample: () => number, perSample: number) {
  const until = performance.now() + budget;
  // Warm-up: a third of the budget, discarded.
  const warm = performance.now() + budget / 3;
  while (performance.now() < warm) sample();
  const times: number[] = [];
  while (times.length < 5 || performance.now() < until) times.push(sample());
  times.sort((a, b) => a - b);
  const scale = 1000 / perSample;
  return {
    min: times[0]! * scale,
    median: times[times.length >> 1]! * scale,
  };
}

/** Keeps results observable so no engine drops the work. */
let sink: unknown;

const rows: Row[] = [];
const wanted = (name: string) =>
  filters.length === 0 ||
  filters.some((filter) => name.toLowerCase().includes(filter));

const cases = benchCases(fake as any);
for (const { name, schema, options, n } of cases) {
  if (!wanted(name)) continue;
  const built = schema();
  let visited = 0;
  createMockGenerator(built, {
    ...options,
    faker: { seed: SEED },
    resolve: () => {
      visited++;
      return SKIP;
    },
  }).generateMany(n);
  const result = measure(() => {
    const generator = createMockGenerator(built, {
      ...options,
      faker: { seed: SEED },
    });
    const start = performance.now();
    for (let i = 0; i < n; i++) sink = generator.generate();
    return performance.now() - start;
  }, n);
  rows.push({ name, ...result, nodes: visited / n });
}

// The `resolve` hook makes the path of every node observable.
const userCase = cases.find((entry) => entry.name === "realistic user")!;
if (wanted("user + resolve hook")) {
  const built = userCase.schema();
  const result = measure(() => {
    const generator = createMockGenerator(built, {
      faker: { seed: SEED },
      // Declines every node, once it has read what it is given.
      resolve: ({ path, schema }) => (path === "?" ? schema : SKIP),
    });
    const start = performance.now();
    for (let i = 0; i < userCase.n; i++) sink = generator.generate();
    return performance.now() - start;
  }, userCase.n);
  rows.push({ name: "user + resolve hook", ...result, nodes: 0 });
}

const COLD = 40;
for (const [label, run] of [
  [
    "cold: user, new schema",
    () => {
      const built = userCase.schema();
      return () =>
        createMockGenerator(built, { faker: { seed: 1 } }).generate();
    },
  ],
  [
    "cold: user, same schema",
    (() => {
      const built = userCase.schema();
      return () => () =>
        createMockGenerator(built, { faker: { seed: 1 } }).generate();
    })(),
  ],
  [
    "construct generator",
    (() => {
      const built = userCase.schema();
      return () => () => createMockGenerator(built, { faker: { seed: 1 } });
    })(),
  ],
] as [string, () => () => unknown][]) {
  if (!wanted(label)) continue;
  const result = measure(() => {
    // Schemas are built outside the clock.
    const work = Array.from({ length: COLD }, run);
    const start = performance.now();
    for (const go of work) sink = go();
    return performance.now() - start;
  }, COLD);
  rows.push({ name: label, ...result, nodes: 0 });
}

if (process.env["BENCH_JSON"]) {
  console.log(JSON.stringify(rows));
} else {
  const runtime = process.versions["bun"]
    ? `bun ${process.versions["bun"]}`
    : `node ${process.versions.node}`;
  const line = (cells: string[]) =>
    cells
      .map((cell, i) => (i === 0 ? cell.padEnd(25) : cell.padStart(12)))
      .join("");
  console.log(`${runtime} — seed ${SEED}, ${budget} ms per case`);
  console.log(
    line(["case", "ops/s", "µs/value", "µs median", "nodes", "ns/node"]),
  );
  for (const { name, min, median, nodes } of rows) {
    console.log(
      line([
        name,
        Math.round(1e6 / min).toLocaleString("en-US"),
        min.toFixed(2),
        median.toFixed(2),
        nodes ? nodes.toFixed(1) : "-",
        nodes ? ((min * 1000) / nodes).toFixed(0) : "-",
      ]),
    );
  }
}
if (sink === undefined && rows.length > 0) console.log("(no value)");
