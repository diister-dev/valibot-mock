/** Locks what the entry points load and export: importing them must stay cheap. */
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { allLocales } from "@faker-js/faker";
import * as core from "../core.ts";
import * as mod from "../mod.ts";
import { assertEquals } from "./+assert.ts";

const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("core is the whole package but the locales", () => {
  const { locales: _, ...rest } = mod;
  assertEquals({ ...core }, rest);
});

test("the exported locales are those of faker, without their fallbacks", () => {
  for (const [name, locale] of Object.entries(mod.locales)) {
    const key = (name === "zh" ? "zh_CN" : name) as keyof typeof allLocales;
    assertEquals(locale, { ...allLocales[key] }, name);
  }
});

test("no source evaluates the root module of faker", () => {
  const files = readdirSync(new URL("../src", import.meta.url));
  const loading = ["mod.ts", "core.ts", ...files.map((name) => `src/${name}`)]
    // Types are erased; a path below the root only loads its own locale.
    .filter((path) =>
      /^(?:import|export) (?!type )[^;]*?"@faker-js\/faker"/m.test(read(path)),
    );
  assertEquals(loading, []);
});

test("both manifests have the same entry points", () => {
  const entries = Object.keys(JSON.parse(read("package.json")).exports);
  assertEquals(
    entries.filter((entry) => entry !== "./package.json"),
    Object.keys(JSON.parse(read("jsr.json")).exports),
  );
});
