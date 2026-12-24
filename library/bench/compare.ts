/**
 * Interleaved A/B of several versions, each sample in its own process:
 *
 *   node bench/compare.ts <node|bun> <rounds> <mod.ts> <mod.ts>… [-- filters]
 *
 * The first version is the reference. Prints the minimum µs/value of each over
 * all rounds and the speed-up against the reference.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import process from "node:process";

const args = process.argv.slice(2);
const split = args.indexOf("--");
const [runtime, rounds, ...versions] = split < 0 ? args : args.slice(0, split);
const filters = split < 0 ? [] : args.slice(split + 1);
const script = fileURLToPath(new URL("./bench.ts", import.meta.url));

const best = versions.map(() => new Map<string, number>());
for (let round = 0; round < Number(rounds); round++) {
  // Reverse every other round, so a drift of the machine hits both ends.
  const order = versions.map((_, index) => index);
  if (round % 2) order.reverse();
  for (const index of order) {
    const run = spawnSync(runtime!, [script, ...filters], {
      env: { ...process.env, BENCH_JSON: "1", BENCH_LIB: versions[index]! },
      encoding: "utf8",
    });
    if (run.status !== 0) throw new Error(run.stderr);
    for (const row of JSON.parse(run.stdout.trim().split("\n").pop()!)) {
      const known = best[index]!.get(row.name) ?? Number.POSITIVE_INFINITY;
      best[index]!.set(row.name, Math.min(known, row.min));
    }
  }
}

const label = (path: string) => path.split("/").at(-2)!.slice(0, 15);
console.log(`${runtime}, best of ${rounds} interleaved runs, µs/value`);
console.log(
  "case".padEnd(25) + versions.map((x) => label(x).padStart(17)).join(""),
);
const ratios = versions.map(() => 0);
for (const [name, reference] of best[0]!) {
  const cells = best.map((map, i) => {
    const time = map.get(name)!;
    ratios[i]! += Math.log(reference / time);
    return `${time.toFixed(2)}${i ? ` x${(reference / time).toFixed(2)}` : ""}`.padStart(
      17,
    );
  });
  console.log(name.padEnd(25) + cells.join(""));
}
console.log(
  "geometric mean".padEnd(25) +
    ratios
      .map((sum, i) =>
        (i ? `x${Math.exp(sum / best[0]!.size).toFixed(2)}` : "").padStart(17),
      )
      .join(""),
);
