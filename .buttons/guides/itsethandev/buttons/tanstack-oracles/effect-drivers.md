# Run Effect programs in an oracle driver

`oracleProperty` registers its own tests, so an oracle can't use `it.effect`. Return a promise from `driver` with `Effect.runPromise`, and provide the services the program needs there.

For a cart whose `add`, `remove` and `quantity` return Effects:

```ts
driver: (actions, observe) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const cart = yield* createCart;
      for (const action of actions) {
        yield* cart[action]("tea");
        observe("quantity", yield* cart.quantity("tea"));
      }
    }),
  ),
```

The driver runs once per generated history. Create state inside it so histories stay independent. Wrap the program in `Effect.scoped` when it acquires resources.

If the law covers failures, use `Effect.exit` and record a plain value such as `{ failed: "OutOfStock" }`. `observe` accepts plain data, not `Exit` or error instances.
