import { describe, expect, it } from "vitest";
import { Node, PATCH_LIMITS, Patch, parsePatch, validatePropsSafety } from "./index";

function makeValidAddNode() {
  return {
    id: "sla-badge-1",
    type: "badge" as const,
    props: { text: "SLA 99%", tone: "success" },
    slot: "header",
    priority: 2,
    a11y: { label: "SLA compliance badge" },
  };
}

function buildNestedProps(depth: number): Record<string, unknown> {
  let current: Record<string, unknown> = { leaf: "ok" };
  for (let level = depth; level > 1; level -= 1) {
    current = { nested: current };
  }
  return current;
}

describe("validatePropsSafety", () => {
  it("accepts plain objects nested up to maxPropsDepth", () => {
    const safeAtMaxDepth = buildNestedProps(PATCH_LIMITS.maxPropsDepth);
    expect(validatePropsSafety(safeAtMaxDepth)).toEqual({ ok: true });
  });

  it("rejects __proto__ at depth 1 and depth 3 when built via JSON.parse", () => {
    const depth1 = JSON.parse('{"__proto__": {"polluted": true}}') as unknown;
    const depth3 = JSON.parse(
      '{"outer": {"inner": {"__proto__": {"polluted": true}}}}',
    ) as unknown;

    expect(validatePropsSafety(depth1).ok).toBe(false);
    expect(validatePropsSafety(depth3).ok).toBe(false);
  });

  it("rejects constructor and prototype keys at any depth and inside arrays", () => {
    expect(validatePropsSafety({ constructor: { prototype: {} } }).ok).toBe(false);
    expect(validatePropsSafety({ style: { prototype: { x: 1 } } }).ok).toBe(false);
    expect(validatePropsSafety({ items: [{ constructor: "bad" }] }).ok).toBe(false);
  });

  it("rejects objects nested deeper than maxPropsDepth", () => {
    const tooDeep = buildNestedProps(PATCH_LIMITS.maxPropsDepth + 1);
    expect(validatePropsSafety(tooDeep).ok).toBe(false);
  });

  it("rejects circular references safely without throwing", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;
    expect(validatePropsSafety(cyclic).ok).toBe(false);
  });
});

describe("Patch schema and parsePatch", () => {
  it("accepts a valid move patch (with and without priority)", () => {
    const withPriority = parsePatch({
      ops: [
        {
          op: "move",
          nodeId: "chart-1",
          toSlot: "sidebar",
          priority: 2,
        },
      ],
      reason: "Move chart to sidebar for compact triage layout",
    });
    const withoutPriority = parsePatch({
      ops: [{ op: "move", nodeId: "chart-1", toSlot: "main" }],
      reason: "  Restore chart to main slot  ",
    });

    expect(withPriority.success).toBe(true);
    expect(withoutPriority.success).toBe(true);
    if (withoutPriority.success) {
      expect(withoutPriority.data.reason).toBe("Restore chart to main slot");
    }
  });

  it("accepts a valid hide patch", () => {
    const result = parsePatch({
      ops: [{ op: "hide", nodeId: "secondary-chart" }],
      reason: "Reduce visual noise during high queue volume",
    });
    expect(result.success).toBe(true);
  });

  it("accepts a valid restyle patch", () => {
    const result = parsePatch({
      ops: [
        {
          op: "restyle",
          nodeId: "badge-1",
          props: { tone: "warning", nested: { size: "sm" } },
        },
      ],
      reason: "Highlight elevated SLA warning state",
    });
    expect(result.success).toBe(true);
  });

  it("accepts a valid add patch without anchor or mustShow", () => {
    const result = parsePatch({
      ops: [{ op: "add", node: makeValidAddNode() }],
      reason: "Surface SLA indicator in header",
    });
    expect(result.success).toBe(true);
  });

  it("rejects empty ops and ops exceeding maxOps", () => {
    const emptyOps = parsePatch({
      ops: [],
      reason: "No operations",
    });
    const tooManyOps = parsePatch({
      ops: Array.from({ length: PATCH_LIMITS.maxOps + 1 }, (_, index) => ({
        op: "hide" as const,
        nodeId: `node-${index}`,
      })),
      reason: "Exceeds maxOps budget",
    });

    expect(emptyOps.success).toBe(false);
    expect(tooManyOps.success).toBe(false);
  });

  it("rejects empty, whitespace-only, or overly long reasons", () => {
    const baseOp = [{ op: "hide" as const, nodeId: "node-1" }];
    expect(parsePatch({ ops: baseOp, reason: "" }).success).toBe(false);
    expect(parsePatch({ ops: baseOp, reason: "   \t\n  " }).success).toBe(false);
    expect(
      parsePatch({
        ops: baseOp,
        reason: "a".repeat(PATCH_LIMITS.maxReasonLength + 1),
      }).success,
    ).toBe(false);
  });

  it("rejects unknown ops and unknown extra keys on Patch and every Op variant", () => {
    const unknownOp = parsePatch({
      ops: [{ op: "delete", nodeId: "node-1" }],
      reason: "Unsupported op",
    });
    const extraOnPatch = parsePatch({
      ops: [{ op: "hide", nodeId: "node-1" }],
      reason: "Extra patch key",
      extraField: true,
    });
    const extraOnMove = parsePatch({
      ops: [{ op: "move", nodeId: "node-1", toSlot: "main", extraField: true }],
      reason: "Extra move key",
    });
    const extraOnHide = parsePatch({
      ops: [{ op: "hide", nodeId: "node-1", extraField: true }],
      reason: "Extra hide key",
    });
    const extraOnRestyle = parsePatch({
      ops: [{ op: "restyle", nodeId: "node-1", props: {}, extraField: true }],
      reason: "Extra restyle key",
    });
    const extraOnAdd = parsePatch({
      ops: [{ op: "add", node: makeValidAddNode(), extraField: true }],
      reason: "Extra add key",
    });
    const extraOnAddNode = parsePatch({
      ops: [
        {
          op: "add",
          node: { ...makeValidAddNode(), extraField: true },
        },
      ],
      reason: "Extra add.node key",
    });
    const extraOnAddA11y = parsePatch({
      ops: [
        {
          op: "add",
          node: {
            ...makeValidAddNode(),
            a11y: { label: "Badge", extraField: true },
          },
        },
      ],
      reason: "Extra add.node.a11y key",
    });

    expect(unknownOp.success).toBe(false);
    expect(extraOnPatch.success).toBe(false);
    expect(extraOnMove.success).toBe(false);
    expect(extraOnHide.success).toBe(false);
    expect(extraOnRestyle.success).toBe(false);
    expect(extraOnAdd.success).toBe(false);
    expect(extraOnAddNode.success).toBe(false);
    expect(extraOnAddA11y.success).toBe(false);
  });

  it("rejects move priorities 4, -1, and 1.5", () => {
    for (const priority of [4, -1, 1.5]) {
      const result = parsePatch({
        ops: [{ op: "move", nodeId: "node-1", toSlot: "main", priority }],
        reason: "Invalid priority",
      });
      expect(result.success).toBe(false);
    }
  });

  it("rejects empty toSlot and IDs or slots longer than maxIdLength", () => {
    const tooLongId = "x".repeat(PATCH_LIMITS.maxIdLength + 1);

    expect(
      parsePatch({
        ops: [{ op: "move", nodeId: "node-1", toSlot: "" }],
        reason: "Empty slot",
      }).success,
    ).toBe(false);

    expect(
      parsePatch({
        ops: [{ op: "hide", nodeId: tooLongId }],
        reason: "ID too long",
      }).success,
    ).toBe(false);

    expect(
      parsePatch({
        ops: [{ op: "move", nodeId: "node-1", toSlot: tooLongId }],
        reason: "Slot too long",
      }).success,
    ).toBe(false);

    expect(
      parsePatch({
        ops: [{ op: "add", node: { ...makeValidAddNode(), id: tooLongId } }],
        reason: "Add node ID too long",
      }).success,
    ).toBe(false);
  });

  it("rejects add.node containing anchor or mustShow", () => {
    const withAnchor = parsePatch({
      ops: [
        {
          op: "add",
          node: { ...makeValidAddNode(), anchor: "pinned" },
        },
      ],
      reason: "Attempt to set anchor via patch",
    });
    const withMustShow = parsePatch({
      ops: [
        {
          op: "add",
          node: { ...makeValidAddNode(), mustShow: true },
        },
      ],
      reason: "Attempt to set mustShow via patch",
    });

    expect(withAnchor.success).toBe(false);
    expect(withMustShow.success).toBe(false);
  });

  it("enforces non-empty a11y.label in add op without altering existing Node schema", () => {
    const existingNodeCheck = Node.safeParse({
      id: "legacy-node",
      type: "badge",
      props: {},
      slot: "header",
      anchor: "free",
      priority: 1,
      a11y: { label: "" },
    });
    expect(existingNodeCheck.success).toBe(true);

    const addEmptyLabel = parsePatch({
      ops: [
        {
          op: "add",
          node: { ...makeValidAddNode(), a11y: { label: "" } },
        },
      ],
      reason: "Missing accessible label",
    });
    const addWhitespaceLabel = parsePatch({
      ops: [
        {
          op: "add",
          node: { ...makeValidAddNode(), a11y: { label: "   " } },
        },
      ],
      reason: "Whitespace accessible label",
    });

    expect(addEmptyLabel.success).toBe(false);
    expect(addWhitespaceLabel.success).toBe(false);
  });

  it("rejects restyle.props with __proto__ at depth 1 and depth 3 via JSON.parse", () => {
    const payloadDepth1 = JSON.parse(
      '{"ops":[{"op":"restyle","nodeId":"n1","props":{"__proto__":{"polluted":true}}}],"reason":"Prototype pollution depth 1"}',
    ) as unknown;
    const payloadDepth3 = JSON.parse(
      '{"ops":[{"op":"restyle","nodeId":"n1","props":{"a":{"b":{"__proto__":{"polluted":true}}}}}],"reason":"Prototype pollution depth 3"}',
    ) as unknown;

    expect(parsePatch(payloadDepth1).success).toBe(false);
    expect(parsePatch(payloadDepth3).success).toBe(false);
  });

  it("rejects add.node.props with __proto__ or nesting deeper than maxPropsDepth", () => {
    const addProto = JSON.parse(
      '{"ops":[{"op":"add","node":{"id":"n2","type":"badge","props":{"__proto__":{"x":1}},"slot":"header","priority":1,"a11y":{"label":"Badge"}}}],"reason":"Add with __proto__"}',
    ) as unknown;
    const deepProps = buildNestedProps(PATCH_LIMITS.maxPropsDepth + 1);

    expect(parsePatch(addProto).success).toBe(false);
    expect(
      parsePatch({
        ops: [{ op: "restyle", nodeId: "n1", props: deepProps }],
        reason: "Excessive props nesting",
      }).success,
    ).toBe(false);
    expect(
      parsePatch({
        ops: [{ op: "add", node: { ...makeValidAddNode(), props: deepProps } }],
        reason: "Excessive add node props nesting",
      }).success,
    ).toBe(false);
  });

  it("exposes Patch.safeParse behavior via parsePatch for non-object LLM input", () => {
    expect(parsePatch(null).success).toBe(false);
    expect(parsePatch("not json").success).toBe(false);
    expect(Patch.safeParse(undefined).success).toBe(false);
    expect(
      parsePatch({
        ops: [{ op: "restyle", nodeId: "n1", props: [] }],
        reason: "Non-object props array",
      }).success,
    ).toBe(false);
  });
});
