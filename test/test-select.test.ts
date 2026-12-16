// Unit tests for change-based test selection (scripts/test-select.ts).
import { describe, expect, test } from "bun:test";
import { discoverTests, selectForChanges, shardFiles } from "../scripts/test-select.ts";

describe("selectForChanges", () => {
  test("skips static checks, build, and all tests for docs, LICENSE, and non-TS iOS changes", () => {
    const plan = selectForChanges([
      "LICENSE",
      "docs/architecture.md",
      "ios/Sources/SlkApp.swift",
      "ios/build.sh",
      ".github/workflows/ios-testflight.yml",
    ]);
    expect(plan.all).toBe(false);
    expect(plan.needStatic).toBe(false);
    expect(plan.needBuild).toBe(false);
    expect(plan.unit).toEqual([]);
    expect(plan.host).toEqual([]);
    expect(plan.chrome).toEqual([]);
    expect(plan.size).toEqual([]);
  });

  test("runs static checks only (no build or tests) for ios/asc.ts and root formatted docs", () => {
    for (const file of ["ios/asc.ts", "README.md", "AGENTS.md"]) {
      const plan = selectForChanges([file]);
      expect(plan.needStatic).toBe(true);
      expect(plan.needBuild).toBe(false);
      expect([...plan.unit, ...plan.host, ...plan.chrome, ...plan.size]).toEqual([]);
    }
  });

  test("selects only the edited unit test file without rebuilding", () => {
    const plan = selectForChanges(["test/blocks.test.ts"]);
    expect(plan.needStatic).toBe(true);
    expect(plan.needBuild).toBe(false);
    expect(plan.unit).toEqual(["test/blocks.test.ts"]);
    expect(plan.host).toEqual([]);
    expect(plan.chrome).toEqual([]);
  });

  test("selects targeted tests + size gate for leaf host modules without unrelated Chrome tests", () => {
    const plan = selectForChanges(["host/redact.ts"]);
    expect(plan.needStatic).toBe(true);
    expect(plan.needBuild).toBe(true);
    expect(plan.size).toEqual(["test/size.test.ts"]);
    expect(plan.host).toContain("test/errors.test.ts");
    expect(plan.host).toContain("test/providers.test.ts");
    expect(plan.unit).toContain("test/boundaries.test.ts");
    expect(plan.chrome).toEqual(["test/failure-page.test.ts"]);

    const stylePlan = selectForChanges(["host/house-style.md"]);
    expect(stylePlan.host).toContain("test/references.test.ts");
    expect(stylePlan.chrome).toContain("test/references-page.test.ts");
  });

  test("selects targeted Chrome tests + size gate for lazy web modules without pure host tests", () => {
    const plan = selectForChanges(["web/settings.tsx"]);
    expect(plan.needStatic).toBe(true);
    expect(plan.needBuild).toBe(true);
    expect(plan.host).toEqual([]);
    expect(plan.size).toEqual(["test/size.test.ts"]);
    expect(plan.chrome).toEqual(["test/push-page.test.ts", "test/settings-page.test.ts"]);
  });

  test("propagates static web/ imports upward to core shell modules (e.g. web/mark.tsx, web/entries.tsx)", () => {
    const allChrome = [...discoverTests().entries()].filter(([, k]) => k === "chrome").map(([f]) => f);
    const markPlan = selectForChanges(["web/mark.tsx"]);
    expect(markPlan.chrome.length).toBe(allChrome.length);
    const entriesPlan = selectForChanges(["web/entries.tsx"]);
    expect(entriesPlan.chrome.length).toBe(allChrome.length);
  });

  test("traces static import graph from shared test helpers to every dependent test", () => {
    const plan = selectForChanges(["test/push-service.ts"]);
    expect(plan.needStatic).toBe(true);
    expect(plan.needBuild).toBe(false);
    expect(plan.host).toContain("test/push.test.ts");
    expect(plan.host).toContain("test/apns.test.ts");
    expect(plan.chrome).toContain("test/push-page.test.ts");
    expect(plan.chrome).not.toContain("test/duo.test.ts");
  });

  test("conservatively runs full suite for core config/build/host files and unknown files", () => {
    const all = discoverTests();
    for (const file of ["package.json", "scripts/build.ts", "host/main.ts", "host/engine.ts", "host/unknown-new.ts"]) {
      const plan = selectForChanges([file]);
      expect(plan.needBuild).toBe(true);
      expect(plan.host.length + plan.chrome.length + plan.size.length).toBeGreaterThanOrEqual(
        [...all.values()].filter((k) => k !== "unit").length,
      );
    }
  });

  test("sharding partitions files disjointly and covers all files", () => {
    const files = [
      "test/thread.test.ts",
      "test/navigation.test.ts",
      "test/composer.test.ts",
      "test/page.test.ts",
      "test/duo.test.ts",
    ];
    const s1 = shardFiles(files, 1, 2);
    const s2 = shardFiles(files, 2, 2);
    expect([...s1, ...s2].sort()).toEqual([...files].sort());
    expect(s1.filter((x) => s2.includes(x))).toEqual([]);
    // Heaviest two files go to different shards.
    expect(s1).toContain("test/thread.test.ts");
    expect(s2).toContain("test/navigation.test.ts");
  });
});
