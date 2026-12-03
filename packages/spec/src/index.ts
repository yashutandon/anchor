export {
  A11yMeta,
  AnchorMode,
  Node,
  NodeType,
  UISpec,
  type NodeInput,
  type UISpecInput,
} from "./schema";
export {
  Op,
  PATCH_LIMITS,
  Patch,
  parsePatch,
  validatePropsSafety,
  type PropsSafetyResult,
} from "./patch";
export {
  applyPatch,
  type ApplyResult,
  type PatchApplyError,
  type PatchErrorCode,
} from "./apply";
export { diffSpecs, type SpecChange, type SpecChangeKind, type SpecDiff } from "./diff";
export { computeChurn, type ChurnOptions } from "./churn";
