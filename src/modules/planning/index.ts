export { planProject } from "./lib/planning.ts";
export { PlanError } from "./lib/plan-errors.ts";
export { BundleNote, PackageManager } from "./plan.ts";
export { assertTargetUnchanged, readTargetSnapshot } from "./lib/target-snapshot.ts";
export { readSavedPlan, writeSavedPlan, type SavedPlan } from "./lib/saved-plan.ts";
export type {
  ChangeKind,
  EntryChange,
  FileChange,
  DeferredChange,
  ChangePlan,
  PlanOptions,
  FileState,
  TargetSnapshot,
} from "./plan.ts";
