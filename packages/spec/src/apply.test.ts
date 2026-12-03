import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { applyPatch, type Node, type Op, type Patch, type UISpec } from "./index";

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    const child = Object.getOwnPropertyDescriptor(value, key)?.value;
    if (child !== undefined) {
      deepFreeze(child);
    }
  }
  return Object.freeze(value);
}

function cloneSpec(spec: UISpec): UISpec {
  return {
    version: spec.version,
    appId: spec.appId,
    nodes: spec.nodes.map((node) => ({
      ...node,
      props: { ...node.props },
      a11y: { ...node.a11y },
    })),
  };
}

function makeBaseSpec(): UISpec {
  return {
    version: 3,
    appId: "support-desk",
    nodes: [
      {
        id: "A",
        type: "stat-card",
        props: { title: "Open", value: "12" },
        slot: "metrics",
        anchor: "pinned",
        priority: 3,
        a11y: { label: "Open tickets" },
        mustShow: true,
      },
      {
        id: "B",
        type: "ticket-table",
        props: { title: "Queue", dense: false },
        slot: "main",
        anchor: "free",
        priority: 2,
        a11y: { label: "Support queue", role: "region" },
        mustShow: false,
      },
      {
        id: "C",
        type: "chart",
        props: { title: "Volume" },
        slot: "sidebar",
        anchor: "free",
        priority: 1,
        a11y: { label: "Volume chart" },
        mustShow: false,
      },
    ],
  };
}

describe("applyPatch", () => {
  it("moves a node to a new slot, keeps priority when omitted, and preserves array order", () => {
    const spec = deepFreeze(makeBaseSpec());
    const patch: Patch = deepFreeze({
      ops: [{ op: "move", nodeId: "B", toSlot: "sidebar" }],
      reason: "Move table to sidebar",
    });

    const result = applyPatch(spec, patch);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.spec.version).toBe(4);
    expect(result.spec.appId).toBe("support-desk");
    expect(result.spec.nodes.map((n) => n.id)).toEqual(["A", "B", "C"]);
    expect(result.spec.nodes[1]?.slot).toBe("sidebar");
    expect(result.spec.nodes[1]?.priority).toBe(2);
  });

  it("updates priority on move when explicitly provided", () => {
    const spec = deepFreeze(makeBaseSpec());
    const patch: Patch = deepFreeze({
      ops: [{ op: "move", nodeId: "C", toSlot: "main", priority: 3 }],
      reason: "Promote chart",
    });

    const result = applyPatch(spec, patch);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.spec.nodes[2]?.slot).toBe("main");
    expect(result.spec.nodes[2]?.priority).toBe(3);
  });

  it("hides a node while preserving order of remaining nodes", () => {
    const spec = deepFreeze(makeBaseSpec());
    const patch: Patch = deepFreeze({
      ops: [{ op: "hide", nodeId: "B" }],
      reason: "Hide queue table",
    });

    const result = applyPatch(spec, patch);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.spec.version).toBe(4);
    expect(result.spec.nodes.map((n) => n.id)).toEqual(["A", "C"]);
  });

  it("restyles props by shallow-merging with patch values winning and leaves non-props untouched", () => {
    const spec = deepFreeze(makeBaseSpec());
    const extraMeta = {
      a11y: { label: "Tampered label" },
      anchor: "pinned",
      mustShow: true,
      slot: "header",
      priority: 0,
      type: "badge",
    };
    const restyleOp: Extract<Op, { op: "restyle" }> = {
      op: "restyle",
      nodeId: "B",
      props: { dense: true, tone: "compact" },
      ...extraMeta,
    };
    const patch: Patch = deepFreeze({
      ops: [restyleOp],
      reason: "Make queue dense",
    });

    const result = applyPatch(spec, patch);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const updatedB = result.spec.nodes[1];
    expect(updatedB?.props).toEqual({
      title: "Queue",
      dense: true,
      tone: "compact",
    });
    expect(updatedB?.a11y).toEqual({ label: "Support queue", role: "region" });
    expect(updatedB?.anchor).toBe("free");
    expect(updatedB?.mustShow).toBe(false);
    expect(updatedB?.slot).toBe("main");
    expect(updatedB?.priority).toBe(2);
    expect(updatedB?.type).toBe("ticket-table");
  });

  it("appends added nodes at the end and forces anchor free and mustShow false", () => {
    const spec = deepFreeze(makeBaseSpec());
    const bypassedFlags = { anchor: "pinned", mustShow: true };
    const addNode: Extract<Op, { op: "add" }>["node"] = {
      id: "D",
      type: "badge",
      props: { text: "Live" },
      slot: "header",
      priority: 1,
      a11y: { label: "Live status badge" },
      ...bypassedFlags,
    };
    const patch: Patch = deepFreeze({
      ops: [{ op: "add", node: addNode }],
      reason: "Add status badge",
    });

    const result = applyPatch(spec, patch);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.spec.nodes.map((n) => n.id)).toEqual(["A", "B", "C", "D"]);
    const added = result.spec.nodes[3];
    expect(added?.anchor).toBe("free");
    expect(added?.mustShow).toBe(false);
  });

  it("allows moving pinned nodes and hiding mustShow nodes because policy belongs to gates", () => {
    const spec = deepFreeze(makeBaseSpec());
    const patch: Patch = deepFreeze({
      ops: [
        { op: "move", nodeId: "A", toSlot: "footer" },
        { op: "hide", nodeId: "A" },
      ],
      reason: "Mechanics only without gate checks",
    });

    const result = applyPatch(spec, patch);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.spec.nodes.map((n) => n.id)).toEqual(["B", "C"]);
  });

  it("returns UNKNOWN_NODE for missing nodeId on move, hide, or restyle", () => {
    const spec = deepFreeze(makeBaseSpec());

    const moveErr = applyPatch(spec, {
      ops: [{ op: "move", nodeId: "Z", toSlot: "main" }],
      reason: "Missing node",
    });
    const hideErr = applyPatch(spec, {
      ops: [{ op: "hide", nodeId: "Z" }],
      reason: "Missing node",
    });
    const restyleErr = applyPatch(spec, {
      ops: [{ op: "restyle", nodeId: "Z", props: { x: 1 } }],
      reason: "Missing node",
    });

    for (const res of [moveErr, hideErr, restyleErr]) {
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("UNKNOWN_NODE");
        expect(res.error.opIndex).toBe(0);
      }
    }
  });

  it("returns DUPLICATE_NODE_ID when adding an id that already exists", () => {
    const spec = deepFreeze(makeBaseSpec());
    const patch: Patch = deepFreeze({
      ops: [
        {
          op: "add",
          node: {
            id: "B",
            type: "badge",
            props: {},
            slot: "header",
            priority: 1,
            a11y: { label: "Duplicate" },
          },
        },
      ],
      reason: "Duplicate id",
    });

    const result = applyPatch(spec, patch);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("DUPLICATE_NODE_ID");
      expect(result.error.opIndex).toBe(0);
    }
  });

  it("applies ops sequentially so hide B then move B fails at opIndex 1, while add then move succeeds", () => {
    const spec = deepFreeze(makeBaseSpec());

    const hideThenMove = applyPatch(spec, {
      ops: [
        { op: "hide", nodeId: "B" },
        { op: "move", nodeId: "B", toSlot: "sidebar" },
      ],
      reason: "Sequential hide then move",
    });
    expect(hideThenMove.ok).toBe(false);
    if (!hideThenMove.ok) {
      expect(hideThenMove.error.code).toBe("UNKNOWN_NODE");
      expect(hideThenMove.error.opIndex).toBe(1);
    }

    const addThenMove = applyPatch(spec, {
      ops: [
        {
          op: "add",
          node: {
            id: "D",
            type: "badge",
            props: {},
            slot: "header",
            priority: 1,
            a11y: { label: "New badge" },
          },
        },
        { op: "move", nodeId: "D", toSlot: "footer", priority: 0 },
      ],
      reason: "Add then move newly added node",
    });
    expect(addThenMove.ok).toBe(true);
    if (addThenMove.ok) {
      const added = addThenMove.spec.nodes[3];
      expect(added?.id).toBe("D");
      expect(added?.slot).toBe("footer");
      expect(added?.priority).toBe(0);
    }
  });

  it("is atomic and keeps the original spec unchanged when a later op fails", () => {
    const spec = deepFreeze(makeBaseSpec());
    const snapshot = cloneSpec(spec);
    const patch: Patch = deepFreeze({
      ops: [
        { op: "move", nodeId: "B", toSlot: "header", priority: 3 },
        { op: "restyle", nodeId: "A", props: { title: "Changed" } },
        { op: "hide", nodeId: "MISSING" },
      ],
      reason: "Fails at op 2",
    });

    const result = applyPatch(spec, patch);
    expect(result).toEqual({
      ok: false,
      error: {
        code: "UNKNOWN_NODE",
        opIndex: 2,
        message: expect.any(String),
      },
    });
    expect("spec" in result).toBe(false);
    expect(spec).toEqual(snapshot);
  });

  it("leaves Object.prototype unpolluted when a hand-built restyle carries an own __proto__ key", () => {
    const spec = deepFreeze(makeBaseSpec());
    const rawProps: Record<string, unknown> = { dense: true };
    Object.defineProperty(rawProps, "__proto__", {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
    });

    const patch: Patch = {
      ops: [{ op: "restyle", nodeId: "B", props: rawProps }],
      reason: "Bypassed parsePatch with own __proto__",
    };

    const result = applyPatch(spec, patch);
    expect(result.ok).toBe(true);
    expect("polluted" in {}).toBe(false);
    expect(Object.prototype).not.toHaveProperty("polluted");
    if (result.ok) {
      const nodeB = result.spec.nodes[1];
      expect(nodeB?.props["dense"]).toBe(true);
      expect(Object.getPrototypeOf(nodeB?.props)).toBe(Object.prototype);
    }
  });

  it("throws instead of returning ok: false if the resulting spec fails UISpec.parse", () => {
    const corruptInputSpec: UISpec = {
      version: Number.NaN,
      appId: "support-desk",
      nodes: [] as Node[],
    };
    const patch: Patch = {
      ops: [
        {
          op: "add",
          node: {
            id: "D",
            type: "badge",
            props: {},
            slot: "header",
            priority: 1,
            a11y: { label: "Badge" },
          },
        },
      ],
      reason: "Should throw on invalid resulting UISpec",
    };

    expect(() => applyPatch(corruptInputSpec, patch)).toThrow(ZodError);
  });
});
