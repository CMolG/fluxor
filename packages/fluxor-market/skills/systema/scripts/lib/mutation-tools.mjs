// The two mutation tools' command lines and report readers (JAVA-2350, moved here by JAVA-1611 so the
// skill carries the one copy; the repository's scripts/lib/mutation/* re-exports them).
import { join } from "node:path";

/** The Maven argv for one module. `-Dmutation` only: the pom profile has no other trigger. */
export function pitArgv({ module, targetClasses }, { threads }) {
  return [
    "-q", "-Dmutation", "-pl", module.replace(/^javadaba-api\//, ""), "-am",
    "test-compile", `org.pitest:pitest-maven:mutationCoverage`,
    `-DtargetClasses=${targetClasses.join(",")}`,
    `-Dthreads=${threads}`,
  ];
}

const STATUSES = new Set(["KILLED", "SURVIVED", "NO_COVERAGE", "TIMED_OUT", "MEMORY_ERROR", "RUN_ERROR", "NON_VIABLE"]);

/** PIT's `mutations.csv` (file, class, mutator, method, line, status, killing test) into mutants, every row kept. */
export function parsePitRows(csv) {
  return csv.split("\n").filter(Boolean).flatMap((row) => {
    const [, klass, mutator, method, line, status] = row.split(",");
    if (!STATUSES.has(status)) return [];
    return [{ klass, line: Number(line), status, mutator: mutator.split(".").at(-1), desc: method }];
  });
}

/** Written to `out`, never to the tree: reports, the sandbox and the incremental file live outside the repository. */
export const strykerConfig = ({ mutate, out, plugins, incrementalFile, command }) => ({
  plugins,
  mutate,
  ...(command
    ? { testRunner: "command", commandRunner: { command }, coverageAnalysis: "off" }
    : { testRunner: "vitest", vitest: { related: false }, coverageAnalysis: "perTest" }),
  reporters: ["json"],
  jsonReporter: { fileName: join(out, "stryker-report.json") },
  tempDirName: join(out, "stryker-tmp"),
  cleanTempDir: true,
  incremental: true,
  incrementalFile: incrementalFile ?? join(out, "stryker-incremental.json"),
});

const MAP = { Killed: "KILLED", Survived: "SURVIVED", NoCoverage: "NO_COVERAGE", Timeout: "TIMED_OUT", RuntimeError: "RUN_ERROR", CompileError: "NON_VIABLE", Ignored: "IGNORED" };

/** Stryker's JSON report into mutants; `lineText` is the mutated line's source, for a shift-proof survivor id. */
export function parseStrykerMutants(report) {
  return Object.entries(report.files ?? {}).flatMap(([file, { mutants, source }]) => {
    const lines = String(source ?? "").split("\n");
    return mutants.map((m) => ({
      file, line: m.location.start.line, status: MAP[m.status] ?? m.status.toUpperCase(),
      mutator: m.mutatorName, desc: m.replacement ?? "", lineText: lines[m.location.start.line - 1] ?? "",
    }));
  });
}
