import type { Op, Patch } from "./patch";
import { type Node, UISpec } from "./schema";

export type PatchErrorCode = "UNKNOWN_NODE" | "DUPLICATE_NODE_ID";

export interface PatchApplyError {
  code: PatchErrorCode;
  opIndex: number;
  message: string;
}

export type ApplyResult =
  { ok: true; spec: UISpec } | { ok: false; error: PatchApplyError };

function fail(code: PatchErrorCode, opIndex: number, message: string): ApplyResult {
  return { ok: false, error: { code, opIndex, message } };
}

function assertNever(value: never): never {
  throw new Error(`Unhandled patch op: ${JSON.stringify(value)}`);
}

// Lookup helper avoids non-null assertions under noUncheckedIndexedAccess while keeping O(1) access.
function findLiveSlot(
  slots: ReadonlyArray<Node | null>,
  indexById: ReadonlyMap<string, number>,
  nodeId: string,
): { index: number; node: Node } | null {
  const index = indexById.get(nodeId);
  if (index === undefined) {
    return null;
  }
  const node = slots[index];
  if (node === undefined || node === null) {
    throw new Error(`Invariant violation: missing live slot for "${nodeId}"`);
  }
  return { index, node };
}

function applySingleOp(
  op: Op,
  opIndex: number,
  slots: Array<Node | null>,
  indexById: Map<string, number>,
): ApplyResult | null {
  switch (op.op) {
    case "move": {
      const found = findLiveSlot(slots, indexById, op.nodeId);
      if (found === null) {
        return fail("UNKNOWN_NODE", opIndex, `Cannot move unknown node "${op.nodeId}"`);
      }
      slots[found.index] = {
        ...found.node,
        slot: op.toSlot,
        ...(op.priority !== undefined ? { priority: op.priority } : {}),
      };
      return null;
    }

    case "hide": {
      const found = findLiveSlot(slots, indexById, op.nodeId);
      if (found === null) {
        return fail("UNKNOWN_NODE", opIndex, `Cannot hide unknown node "${op.nodeId}"`);
      }
      // Tombstoning keeps remaining slot indices stable in O(1) without splicing.
      slots[found.index] = null;
      indexById.delete(op.nodeId);
      return null;
    }

    case "restyle": {
      const found = findLiveSlot(slots, indexById, op.nodeId);
      if (found === null) {
        return fail(
          "UNKNOWN_NODE",
          opIndex,
          `Cannot restyle unknown node "${op.nodeId}"`,
        );
      }
      // Shallow-merge props via object spread only (never Object.assign or dynamic keys)
      // and leave all structural/a11y fields on the existing node untouched.
      slots[found.index] = {
        ...found.node,
        props: { ...found.node.props, ...op.props },
      };
      return null;
    }

    case "add": {
      if (indexById.has(op.node.id)) {
        return fail(
          "DUPLICATE_NODE_ID",
          opIndex,
          `Node "${op.node.id}" already exists`,
        );
      }
      // Explicitly construct the added node so anchor is always "free" and mustShow is always false.
      const addedNode: Node = {
        id: op.node.id,
        type: op.node.type,
        props: { ...op.node.props },
        slot: op.node.slot,
        priority: op.node.priority,
        a11y: {
          label: op.node.a11y.label,
          ...(op.node.a11y.role !== undefined ? { role: op.node.a11y.role } : {}),
        },
        anchor: "free",
        mustShow: false,
      };
      indexById.set(addedNode.id, slots.length);
      slots.push(addedNode);
      return null;
    }

    default:
      return assertNever(op);
  }
}

/**
 * Purely and atomically applies a validated Patch to a UISpec in O(n + ops) time.
 *
 * Precondition: `patch` must already have passed `parsePatch` before reaching this function.
 * Policy boundary: `applyPatch` performs mechanics only and does NOT check `pinned` nodes,
 * `mustShow`, or the churn budget — deterministic gates enforce those rules.
 */
export function applyPatch(spec: UISpec, patch: Patch): ApplyResult {
  const slots: Array<Node | null> = [...spec.nodes];
  const indexById = new Map<string, number>();

  for (let index = 0; index < spec.nodes.length; index += 1) {
    const node = spec.nodes[index];
    if (node !== undefined) {
      indexById.set(node.id, index);
    }
  }

  for (let opIndex = 0; opIndex < patch.ops.length; opIndex += 1) {
    const op = patch.ops[opIndex];
    if (op === undefined) {
      throw new Error(`Invariant violation: missing op at index ${opIndex}`);
    }
    const failure = applySingleOp(op, opIndex, slots, indexById);
    if (failure !== null) {
      return failure;
    }
  }

  const nextNodes = slots.filter((node): node is Node => node !== null);
  const candidate: UISpec = {
    version: spec.version + 1,
    appId: spec.appId,
    nodes: nextNodes,
  };

  // Output failing UISpec.parse indicates an internal bug, so let ZodError throw.
  return { ok: true, spec: UISpec.parse(candidate) };
}
