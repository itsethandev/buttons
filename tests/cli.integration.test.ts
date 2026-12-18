import * as path from "node:path";

import { test } from "vitest";

import { cliScenarios, runCliScenario } from "./shared/cli-scenarios.ts";

test.for(cliScenarios)("$name", { timeout: 60_000 }, (scenario, t) =>
  runCliScenario(scenario, t, [process.execPath, path.resolve("bin/buttons.js")]),
);
