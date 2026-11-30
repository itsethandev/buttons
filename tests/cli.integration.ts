import * as path from "node:path";

import { test } from "vitest";

import { cliScenarios, runCliScenario } from "./shared/cli-scenarios.ts";

for (const scenario of cliScenarios) {
  test(scenario.name, { timeout: 60_000 }, (t) =>
    runCliScenario(scenario, t, [process.execPath, path.resolve("bin/buttons.js")]),
  );
}
