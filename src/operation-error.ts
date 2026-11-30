import { Schema } from "effect";

export class OperationError extends Schema.TaggedError<
  OperationError,
  { readonly brand: unique symbol }
>()("OperationError", { detail: Schema.String }) {
  override get message(): string {
    return this.detail;
  }
}
