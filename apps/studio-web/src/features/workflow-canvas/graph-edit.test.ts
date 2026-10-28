import { describe, expect, it } from "vitest";
import {
  addNode,
  catalogByType,
  connectPorts,
  connectableTargets,
  connectionProblem,
  nextEdgeId,
  nextNodeId,
  nodePorts,
  removeNode,
  serializeGraph,
  wouldCreateCycle,
  type WorkflowGraph,
  type WorkflowNodeType,
} from "@/features/workflow-canvas/graph-edit";

function entry(
  node_type: string,
  inputs: Record<string, string>,
  outputs: Record<string, string>,
): WorkflowNodeType {
  return {
    node_type,
    inputs,
    outputs,
    executor: "real",
    spends_quota: false,
    cacheable: false,
    config_schema: {},
  };
}

const catalog = catalogByType([
  entry("ScriptInput", {}, { script: "Script" }),
  entry("ManualApproval", { in: "Prompt" }, { out: "Prompt" }),
  entry("VideoGenerate", { prompt: "Prompt" }, { task: "TaskRef" }),
  entry("WaitForTask", { task: "TaskRef" }, { video: "VideoAsset" }),
]);

const graph: WorkflowGraph = {
  nodes: [
    { node_id: "a", node_type: "ManualApproval" },
    { node_id: "v", node_type: "VideoGenerate" },
    { node_id: "w", node_type: "WaitForTask" },
  ],
  edges: [
    {
      edge_id: "e1",
      source_node_id: "a",
      source_port: "out",
      target_node_id: "v",
      target_port: "prompt",
    },
  ],
};

describe("graph-edit", () => {
  it("derives ports from the catalog and keeps ports only an edge mentions", () => {
    const legacy = { node_id: "x", node_type: "Unknown" };
    const ports = nodePorts(legacy, catalog, [
      {
        edge_id: "e9",
        source_node_id: "x",
        source_port: "out",
        target_node_id: "a",
        target_port: "in",
      },
    ]);
    expect(ports).toEqual({ inputs: [], outputs: [{ name: "out", type: null }] });
    expect(nodePorts(graph.nodes[1]!, catalog, []).inputs).toEqual([
      { name: "prompt", type: "Prompt" },
    ]);
  });

  it("creates unique readable node and edge ids", () => {
    expect(nextNodeId("VideoGenerate", [])).toBe("n_video_generate");
    expect(nextNodeId("VideoGenerate", ["n_video_generate"])).toBe("n_video_generate_2");
    expect(nextNodeId("Batch/FanOut", [])).toBe("n_batch_fan_out");
    expect(nextEdgeId(graph.edges)).toBe("e2");
    expect(
      nextEdgeId([
        { ...graph.edges[0]!, edge_id: "e7" },
        { ...graph.edges[0]!, edge_id: "custom" },
      ]),
    ).toBe("e8");
  });

  it("adds a node with the catalog ports and an empty config", () => {
    const { graph: next, nodeId } = addNode(graph, catalog.get("WaitForTask")!);
    expect(nodeId).toBe("n_wait_for_task");
    expect(next.nodes[next.nodes.length - 1]).toEqual({
      node_id: "n_wait_for_task",
      node_type: "WaitForTask",
      config: {},
      inputs: { task: "TaskRef" },
      outputs: { video: "VideoAsset" },
    });
  });

  it("mirrors the backend connection rules", () => {
    expect(
      connectionProblem(graph, catalog, {
        source: "v",
        sourcePort: "task",
        target: "v",
        targetPort: "prompt",
      }),
    ).toBe("self");
    expect(
      connectionProblem(graph, catalog, {
        source: "v",
        sourcePort: "nope",
        target: "w",
        targetPort: "task",
      }),
    ).toBe("unknown_port");
    expect(
      connectionProblem(graph, catalog, {
        source: "a",
        sourcePort: "out",
        target: "w",
        targetPort: "task",
      }),
    ).toBe("type_mismatch");
    expect(
      connectionProblem(graph, catalog, {
        source: "a",
        sourcePort: "out",
        target: "v",
        targetPort: "prompt",
      }),
    ).toBe("input_taken");
    const chained: WorkflowGraph = {
      nodes: [...graph.nodes, { node_id: "a2", node_type: "ManualApproval" }],
      edges: [
        {
          edge_id: "e1",
          source_node_id: "a",
          source_port: "out",
          target_node_id: "a2",
          target_port: "in",
        },
      ],
    };
    expect(
      connectionProblem(chained, catalog, {
        source: "a2",
        sourcePort: "out",
        target: "a",
        targetPort: "in",
      }),
    ).toBe("cycle");
    expect(wouldCreateCycle(chained.edges, "a", "a2")).toBe(false);
  });

  it("connects allowed ports and lists only the free compatible inputs", () => {
    expect(connectableTargets(graph, catalog, "v", "task")).toEqual([
      { target: "w", targetPort: "task" },
    ]);
    const { graph: next, problem } = connectPorts(graph, catalog, {
      source: "v",
      sourcePort: "task",
      target: "w",
      targetPort: "task",
    });
    expect(problem).toBeNull();
    expect(next.edges[next.edges.length - 1]).toEqual({
      edge_id: "e2",
      source_node_id: "v",
      source_port: "task",
      target_node_id: "w",
      target_port: "task",
    });
    expect(connectableTargets(next, catalog, "v", "task")).toEqual([]);
  });

  it("removes a node together with its edges and serializes what the parser reads", () => {
    const next = removeNode(graph, "v");
    expect(next.edges).toEqual([]);
    expect(serializeGraph(next)).toEqual({
      nodes: [
        { node_id: "a", node_type: "ManualApproval", config: {}, inputs: {}, outputs: {} },
        { node_id: "w", node_type: "WaitForTask", config: {}, inputs: {}, outputs: {} },
      ],
      edges: [],
    });
  });
});
