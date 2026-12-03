import { z } from "zod";
import { A11yMeta, Node } from "./schema";

// Initial operational bounds for LLM patch proposals.
// Marked as proposals until calibrated against real production telemetry and evals.
export const PATCH_LIMITS = {
  maxOps: 20,
  maxReasonLength: 500,
  maxIdLength: 100,
  maxPropsDepth: 8,
} as const;

const FORBIDDEN_PROP_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export type PropsSafetyResult =
  { ok: true } | { ok: false; error: string; path: Array<string | number> };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function inspectPropsValue(
  value: unknown,
  depth: number,
  maxDepth: number,
  path: Array<string | number>,
  seen: WeakSet<object>,
): PropsSafetyResult {
  if (value === null || typeof value !== "object") {
    return { ok: true };
  }

  if (seen.has(value)) {
    return {
      ok: false,
      error: "Circular reference is not allowed in props",
      path,
    };
  }

  if (depth > maxDepth) {
    return {
      ok: false,
      error: `Props nesting exceeds max depth of ${maxDepth}`,
      path,
    };
  }

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        const result = inspectPropsValue(
          value[index],
          depth + 1,
          maxDepth,
          [...path, index],
          seen,
        );
        if (!result.ok) {
          return result;
        }
      }
      return { ok: true };
    }

    if (!isPlainObject(value)) {
      return {
        ok: false,
        error: "Props may only contain plain objects, arrays, and primitives",
        path,
      };
    }

    for (const key of Object.getOwnPropertyNames(value)) {
      if (FORBIDDEN_PROP_KEYS.has(key)) {
        return {
          ok: false,
          error: `Forbidden property key "${key}"`,
          path: [...path, key],
        };
      }
      const child = Object.getOwnPropertyDescriptor(value, key)?.value;
      const result = inspectPropsValue(
        child,
        depth + 1,
        maxDepth,
        [...path, key],
        seen,
      );
      if (!result.ok) {
        return result;
      }
    }

    return { ok: true };
  } finally {
    seen.delete(value);
  }
}

/**
 * Recursively guards props against prototype-pollution keys and excessive nesting.
 * Top-level keys are inspected at depth 1.
 */
export function validatePropsSafety(
  value: unknown,
  maxDepth: number = PATCH_LIMITS.maxPropsDepth,
): PropsSafetyResult {
  if (!isPlainObject(value)) {
    return {
      ok: false,
      error: "Props must be a plain object",
      path: [],
    };
  }
  return inspectPropsValue(value, 1, maxDepth, [], new WeakSet());
}

// Zod v4 z.record() skips own "__proto__" keys before downstream checks run, so
// validatePropsSafety inspects the raw unknown input first before piping to z.record.
const SafeProps = z
  .unknown()
  .superRefine((value, ctx) => {
    const result = validatePropsSafety(value, PATCH_LIMITS.maxPropsDepth);
    if (!result.ok) {
      ctx.addIssue({
        code: "custom",
        message: result.error,
        path: result.path,
      });
    }
  })
  .pipe(z.record(z.string(), z.unknown()));

const NonEmptyId = z.string().min(1).max(PATCH_LIMITS.maxIdLength);
const PriorityInt = z.number().int().min(0).max(3);

// Design rule: no op can set or change anchor, mustShow, or a11y of an existing node.
// Nodes added by an add op omit anchor/mustShow and always become anchor: "free",
// mustShow: false inside applyPatch; add enforces a non-empty a11y.label without altering Node.
const AddNodeA11y = z.strictObject({
  ...A11yMeta.shape,
  label: z.string().trim().min(1),
});

const AddNode = z.strictObject({
  ...Node.omit({ anchor: true, mustShow: true }).shape,
  id: NonEmptyId,
  slot: NonEmptyId,
  priority: PriorityInt,
  props: SafeProps,
  a11y: AddNodeA11y,
});

const MoveOp = z.strictObject({
  op: z.literal("move"),
  nodeId: NonEmptyId,
  toSlot: NonEmptyId,
  priority: PriorityInt.optional(),
});

const HideOp = z.strictObject({
  op: z.literal("hide"),
  nodeId: NonEmptyId,
});

const RestyleOp = z.strictObject({
  op: z.literal("restyle"),
  nodeId: NonEmptyId,
  props: SafeProps,
});

const AddOp = z.strictObject({
  op: z.literal("add"),
  node: AddNode,
});

export const Op = z.discriminatedUnion("op", [MoveOp, HideOp, RestyleOp, AddOp]);

export type Op = z.infer<typeof Op>;

export const Patch = z.strictObject({
  ops: z.array(Op).min(1).max(PATCH_LIMITS.maxOps),
  reason: z.string().trim().min(1).max(PATCH_LIMITS.maxReasonLength),
});

export type Patch = z.infer<typeof Patch>;

/**
 * Validates untrusted patch payloads (such as LLM output) before applyPatch runs.
 */
export function parsePatch(input: unknown) {
  return Patch.safeParse(input);
}
