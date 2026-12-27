# Check stateful rules with an oracle

An oracle runs generated sequences of actions through your code and through a simple model, then compares the results. Write one when a rule must hold across many combinations of state and actions. Keep example tests for single cases, error messages and rendered output.

Name the file `*.oracle.test.ts` and place it with the module's other tests. It runs in `test:unit` and `check:ci`. The `oracle/*` lint rules require a law comment and keep ordinary tests out of the file.

`src/modules/cart/tests/quantities.oracle.test.ts` checks a cart created by `createCart`:

````ts
/*
 * This oracle owns the cart's quantities, checked on `quantity` after every action.
 *
 * ```ts
 * cart.add("tea"); // → quantity("tea") goes up by 1
 * cart.remove("tea"); // → quantity("tea") goes down by 1, never below 0
 * ```
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";

import { createCart } from "../index";

type Action = "add" | "remove";

oracleProperty<Action[], number[]>({
  id: "cart.quantities",
  owns: ["src/modules/cart/lib/cart.ts"],
  law: {
    statement: "For every sequence of adds and removes, the quantity never drops below zero.",
    authority: "Cart requirements, Quantities",
    limits: "One product and up to 12 actions.",
  },
  histories: {
    arbitrary: fc.array(fc.constantFrom<Action[]>("add", "remove"), { maxLength: 12 }),
    runs: 100,
    fixedSeeds: [1],
    fixed: [{ name: "remove from an empty cart", history: ["remove", "add"] }],
  },
  model: (actions) => {
    let quantity = 0;
    return actions.map((action) => {
      quantity = action === "add" ? quantity + 1 : Math.max(0, quantity - 1);
      return quantity;
    });
  },
  driver: (actions, observe) => {
    const cart = createCart();
    for (const action of actions) {
      cart[action]("tea");
      observe("quantity", cart.quantity("tea"));
    }
  },
  check: (_actions, trace, expected) =>
    differs(
      "quantity",
      "quantities",
      trace.map(({ value }) => value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: "a quantity below zero",
      law: "quantities",
      history: { fixed: "remove from an empty cart" },
      corrupt: ([, ...rest]) => [{ checkpoint: "quantity", value: -1 }, ...rest],
    },
  ],
});
````

- **`law`** states the promise. Take it from a requirement or a maintainer's decision, not from what the code currently does. `authority` says who made that decision or links to where it is recorded, such as a decision record.
- **`histories`** are the sequences of actions to try. `arbitrary` generates them, and `fixed` lists specific ones to run every time.
- **`model`** computes the expected result without importing the code it checks.
- **`driver`** calls the module's public entry point and records what a caller sees.
- **`calibrations`** prove that `check` rejects a known wrong answer.
- **`owns`** lists the source files for the gap check. Update these paths when you move a file.

## Fix a random failure

Each run repeats the fixed seeds and tries one new random seed, so CI can find a bug that the current change didn't cause. Run the `Replay:` command from the failure to reproduce it. Fix the bug and add the counterexample to `histories.fixed`. If the code is right, correct the model or change the law. Don't rerun CI to clear the failure.

## Find what an oracle misses

`@@typescript:script-runner@@ test:gaps` runs the Oracles gap check, a form of mutation testing. It makes small changes to copies of the files in `owns`, then reruns your oracles. Each change that no oracle catches is a **gap**. Ordinary tests don't count.

Run it after you write or change an oracle. It exits with 0 even when it finds gaps, so read the report. `check:ci` and `test:all` omit it.
