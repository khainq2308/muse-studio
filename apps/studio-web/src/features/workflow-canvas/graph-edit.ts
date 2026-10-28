import type { components } from "@/lib/api/schema";

/**
 * Pure graph editing for the workflow canvas. The server (`PUT .../graph`) is the authority: it
 * re-validates ports, port types, single-bound inputs and cycles and answers 422. These checks
 * only keep obviously invalid edits out of the draft.
 */
export type WorkflowNodeOut = components["schemas"]["WorkflowNodeOut"];
export type WorkflowEdgeOut = components["schemas"]["WorkflowEdgeOut"];
export type WorkflowNodeType = components["schemas"]["WorkflowNodeTypeOut"];
export type WorkflowExecutorKind = WorkflowNodeType["executor"];
type JsonValue = components["schemas"]["muse_orchestrator__api__workflows__JsonValue"];

export interface WorkflowGraph {
  nodes: WorkflowNodeOut[];
  edges: WorkflowEdgeOut[];
}

export interface NodePort {
  name: string;
  /** Port type from the catalog (or the node itself); null when only an edge mentions it. */
  type: string | null;
}

export interface NodePorts {
  inputs: NodePort[];
  outputs: NodePort[];
}

export type NodeTypeCatalog = ReadonlyMap<string, WorkflowNodeType>;

export function catalogByType(catalog: readonly WorkflowNodeType[] | undefined): NodeTypeCatalog {
  return new Map((catalog ?? []).map((entry) => [entry.node_type, entry]));
}

function portTypes(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

/**
 * Ports of a node: the catalog's typed ports, the node's own stored ports, and any port an edge
 * refers to (so an existing edge always has a handle to attach to, even for an unknown type).
 */
export function nodePorts(
  node: WorkflowNodeOut,
  catalog: NodeTypeCatalog,
  edges: readonly WorkflowEdgeOut[],
): NodePorts {
  const entry = catalog.get(node.node_type);
  const collect = (
    catalogPorts: Record<string, string> | undefined,
    own: unknown,
    referenced: string[],
  ): NodePort[] => {
    const ports = new Map<string, string | null>();
    for (const [name, type] of Object.entries(catalogPorts ?? {})) ports.set(name, type);
    for (const [name, type] of Object.entries(portTypes(own))) {
      if (!ports.has(name)) ports.set(name, type);
    }
    for (const name of referenced) if (!ports.has(name)) ports.set(name, null);
    return [...ports].map(([name, type]) => ({ name, type }));
  };
  return {
    inputs: collect(
      entry?.inputs,
      node.inputs,
      edges.filter((edge) => edge.target_node_id === node.node_id).map((edge) => edge.target_port),
    ),
    outputs: collect(
      entry?.outputs,
      node.outputs,
      edges.filter((edge) => edge.source_node_id === node.node_id).map((edge) => edge.source_port),
    ),
  };
}

/** `VideoGenerate` -> `video_generate`, `Batch/FanOut` -> `batch_fan_out`. */
function slugNodeType(nodeType: string): string {
  const slug = nodeType
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  return slug || "node";
}

/** A readable node id that is unique in the graph (`n_video_generate`, then `_2`, `_3`, ...). */
export function nextNodeId(nodeType: string, existingIds: Iterable<string>): string {
  const taken = new Set(existingIds);
  const base = `n_${slugNodeType(nodeType)}`.slice(0, 56);
  if (!taken.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base}_${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** `e<n>` one above the highest numeric edge id in use, skipping any id that is taken. */
export function nextEdgeId(edges: readonly WorkflowEdgeOut[]): string {
  const taken = new Set(edges.map((edge) => edge.edge_id));
  let next =
    edges.reduce((max, edge) => {
      const match = /^e(\d+)$/.exec(edge.edge_id);
      return match ? Math.max(max, Number(match[1])) : max;
    }, 0) + 1;
  while (taken.has(`e${next}`)) next += 1;
  return `e${next}`;
}

/** Appends a node of a catalog type with the catalog's ports and an empty config. */
export function addNode(
  graph: WorkflowGraph,
  entry: WorkflowNodeType,
): { graph: WorkflowGraph; nodeId: string } {
  const nodeId = nextNodeId(
    entry.node_type,
    graph.nodes.map((node) => node.node_id),
  );
  const node: WorkflowNodeOut = {
    node_id: nodeId,
    node_type: entry.node_type,
    config: {},
    inputs: { ...entry.inputs },
    outputs: { ...entry.outputs },
  };
  return { graph: { ...graph, nodes: [...graph.nodes, node] }, nodeId };
}

/** Removes a node and every edge attached to it. */
export function removeNode(graph: WorkflowGraph, nodeId: string): WorkflowGraph {
  return {
    nodes: graph.nodes.filter((node) => node.node_id !== nodeId),
    edges: graph.edges.filter(
      (edge) => edge.source_node_id !== nodeId && edge.target_node_id !== nodeId,
    ),
  };
}

export function removeEdge(graph: WorkflowGraph, edgeId: string): WorkflowGraph {
  return { ...graph, edges: graph.edges.filter((edge) => edge.edge_id !== edgeId) };
}

export function edgesOfNode(graph: WorkflowGraph, nodeId: string): WorkflowEdgeOut[] {
  return graph.edges.filter(
    (edge) => edge.source_node_id === nodeId || edge.target_node_id === nodeId,
  );
}

export function updateNodeConfig(
  graph: WorkflowGraph,
  nodeId: string,
  config: Record<string, JsonValue>,
): WorkflowGraph {
  return {
    ...graph,
    nodes: graph.nodes.map((node) => (node.node_id === nodeId ? { ...node, config } : node)),
  };
}

export interface PortConnection {
  source: string;
  sourcePort: string;
  target: string;
  targetPort: string;
}

export type ConnectionProblem =
  "self" | "unknown_node" | "unknown_port" | "type_mismatch" | "input_taken" | "cycle";

/** True when adding `source -> target` would close a cycle (target already reaches source). */
export function wouldCreateCycle(
  edges: readonly WorkflowEdgeOut[],
  source: string,
  target: string,
): boolean {
  if (source === target) return true;
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    adjacency.set(edge.source_node_id, [
      ...(adjacency.get(edge.source_node_id) ?? []),
      edge.target_node_id,
    ]);
  }
  const seen = new Set<string>([target]);
  const stack = [target];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === source) return true;
    for (const next of adjacency.get(current) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        stack.push(next);
      }
    }
  }
  return false;
}

/** Why a connection is not allowed, mirroring the backend rules; null when it is allowed. */
export function connectionProblem(
  graph: WorkflowGraph,
  catalog: NodeTypeCatalog,
  connection: PortConnection,
): ConnectionProblem | null {
  if (connection.source === connection.target) return "self";
  const source = graph.nodes.find((node) => node.node_id === connection.source);
  const target = graph.nodes.find((node) => node.node_id === connection.target);
  if (!source || !target) return "unknown_node";
  const sourcePort = nodePorts(source, catalog, graph.edges).outputs.find(
    (port) => port.name === connection.sourcePort,
  );
  const targetPort = nodePorts(target, catalog, graph.edges).inputs.find(
    (port) => port.name === connection.targetPort,
  );
  if (!sourcePort || !targetPort) return "unknown_port";
  if (sourcePort.type === null || targetPort.type === null || sourcePort.type !== targetPort.type) {
    return "type_mismatch";
  }
  if (
    graph.edges.some(
      (edge) =>
        edge.target_node_id === connection.target && edge.target_port === connection.targetPort,
    )
  ) {
    return "input_taken";
  }
  if (wouldCreateCycle(graph.edges, connection.source, connection.target)) return "cycle";
  return null;
}

/** Adds the edge when it is allowed; otherwise returns the problem and the unchanged graph. */
export function connectPorts(
  graph: WorkflowGraph,
  catalog: NodeTypeCatalog,
  connection: PortConnection,
): { graph: WorkflowGraph; problem: ConnectionProblem | null } {
  const problem = connectionProblem(graph, catalog, connection);
  if (problem) return { graph, problem };
  const edge: WorkflowEdgeOut = {
    edge_id: nextEdgeId(graph.edges),
    source_node_id: connection.source,
    source_port: connection.sourcePort,
    target_node_id: connection.target,
    target_port: connection.targetPort,
  };
  return { graph: { ...graph, edges: [...graph.edges, edge] }, problem: null };
}

/**
 * Every allowed `(target node, input port)` for one output port of `sourceId`, used by the
 * keyboard-accessible connect form in the inspector.
 */
export function connectableTargets(
  graph: WorkflowGraph,
  catalog: NodeTypeCatalog,
  sourceId: string,
  sourcePort: string,
): { target: string; targetPort: string }[] {
  const result: { target: string; targetPort: string }[] = [];
  for (const node of graph.nodes) {
    for (const port of nodePorts(node, catalog, graph.edges).inputs) {
      const connection = {
        source: sourceId,
        sourcePort,
        target: node.node_id,
        targetPort: port.name,
      };
      if (connectionProblem(graph, catalog, connection) === null) {
        result.push({ target: node.node_id, targetPort: port.name });
      }
    }
  }
  return result;
}

/** Body of `PUT .../graph`: nodes and edges exactly as the backend parser reads them. */
export function serializeGraph(graph: WorkflowGraph): {
  nodes: Record<string, unknown>[];
  edges: Record<string, unknown>[];
} {
  return {
    nodes: graph.nodes.map((node) => ({
      node_id: node.node_id,
      node_type: node.node_type,
      config: node.config ?? {},
      inputs: node.inputs ?? {},
      outputs: node.outputs ?? {},
    })),
    edges: graph.edges.map((edge) => ({
      edge_id: edge.edge_id,
      source_node_id: edge.source_node_id,
      source_port: edge.source_port,
      target_node_id: edge.target_node_id,
      target_port: edge.target_port,
    })),
  };
}
