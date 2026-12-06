// ============================================================================
// Orchid — Dependency Graph
// ============================================================================
// Directed graph modeling file and symbol relationships using forward and
// reverse adjacency lists.
// ============================================================================

import {
  DependencyEdge,
  GraphNode,
  RelationshipType,
  SerializedGraph,
  SCHEMA_VERSION,
} from '../types';

export class DependencyGraph {
  private nodes: Map<string, GraphNode> = new Map();
  private forwardEdges: Map<string, DependencyEdge[]> = new Map();
  private reverseEdges: Map<string, DependencyEdge[]> = new Map();

  addNode(node: GraphNode): void {
    this.nodes.set(node.id, node);
  }

  getNode(id: string): GraphNode | undefined {
    return this.nodes.get(id);
  }

  hasNode(id: string): boolean {
    return this.nodes.has(id);
  }

  removeNode(id: string): void {
    this.nodes.delete(id);

    const forward = this.forwardEdges.get(id) ?? [];
    for (const edge of forward) {
      const reverse = this.reverseEdges.get(edge.target);
      if (reverse) {
        this.reverseEdges.set(
          edge.target,
          reverse.filter((e) => e.source !== id)
        );
      }
    }
    this.forwardEdges.delete(id);

    const reverse = this.reverseEdges.get(id) ?? [];
    for (const edge of reverse) {
      const forward2 = this.forwardEdges.get(edge.source);
      if (forward2) {
        this.forwardEdges.set(
          edge.source,
          forward2.filter((e) => e.target !== id)
        );
      }
    }
    this.reverseEdges.delete(id);
  }

  addEdge(
    source: string,
    target: string,
    type: RelationshipType,
    metadata?: Record<string, string>
  ): void {
    const edge: DependencyEdge = { source, target, type, metadata };

    const existing = this.forwardEdges.get(source) ?? [];
    if (existing.some((e) => e.target === target && e.type === type)) {
      return;
    }

    if (!this.forwardEdges.has(source)) {
      this.forwardEdges.set(source, []);
    }
    this.forwardEdges.get(source)!.push(edge);

    if (!this.reverseEdges.has(target)) {
      this.reverseEdges.set(target, []);
    }
    this.reverseEdges.get(target)!.push(edge);
  }

  getOutgoingEdges(nodeId: string): DependencyEdge[] {
    return this.forwardEdges.get(nodeId) ?? [];
  }

  getIncomingEdges(nodeId: string): DependencyEdge[] {
    return this.reverseEdges.get(nodeId) ?? [];
  }

  getDirectDependencies(nodeId: string): string[] {
    return (this.forwardEdges.get(nodeId) ?? []).map((e) => e.target);
  }

  getDirectDependents(nodeId: string): string[] {
    return (this.reverseEdges.get(nodeId) ?? []).map((e) => e.source);
  }

  getDependenciesByType(nodeId: string, type: RelationshipType): string[] {
    return (this.forwardEdges.get(nodeId) ?? [])
      .filter((e) => e.type === type)
      .map((e) => e.target);
  }

  getDependentsByType(nodeId: string, type: RelationshipType): string[] {
    return (this.reverseEdges.get(nodeId) ?? [])
      .filter((e) => e.type === type)
      .map((e) => e.source);
  }

  getTransitiveDependencies(nodeId: string, maxDepth: number = 5): string[] {
    return this.bfsTraversal(nodeId, 'forward', maxDepth);
  }

  getTransitiveDependents(nodeId: string, maxDepth: number = 5): string[] {
    return this.bfsTraversal(nodeId, 'reverse', maxDepth);
  }

  /**
   * Finds shortest directed path between sourceId and targetId within maxDepth hops.
   */
  findPath(sourceId: string, targetId: string, maxDepth: number = 4): string[] | null {
    if (sourceId === targetId) return [sourceId];
    if (!this.nodes.has(sourceId) || !this.nodes.has(targetId)) return null;

    const parent = new Map<string, string>();
    const queue: Array<{ id: string; depth: number }> = [{ id: sourceId, depth: 0 }];
    const visited = new Set<string>([sourceId]);

    while (queue.length > 0) {
      const { id, depth } = queue.shift()!;
      if (depth >= maxDepth) continue;

      for (const edge of this.forwardEdges.get(id) ?? []) {
        const next = edge.target;
        if (!visited.has(next)) {
          visited.add(next);
          parent.set(next, id);

          if (next === targetId) {
            const path: string[] = [];
            let current: string | undefined = targetId;
            while (current !== undefined) {
              path.unshift(current);
              current = parent.get(current);
            }
            return path;
          }

          queue.push({ id: next, depth: depth + 1 });
        }
      }
    }

    return null;
  }

  /**
   * Finds circular file-level import cycles via DFS.
   */
  findImportCycles(): string[][] {
    const cycles: string[][] = [];
    const state = new Map<string, 'visiting' | 'visited'>();
    const stack: string[] = [];
    const seenKeys = new Set<string>();

    const fileNodes = Array.from(this.nodes.keys()).filter((id) =>
      id.startsWith('file:')
    );

    const dfs = (nodeId: string): void => {
      state.set(nodeId, 'visiting');
      stack.push(nodeId);

      for (const edge of this.forwardEdges.get(nodeId) ?? []) {
        if (edge.type !== 'IMPORTS') continue;
        const target = edge.target;
        const targetState = state.get(target);
        if (targetState === 'visiting') {
          const cycleStart = stack.indexOf(target);
          if (cycleStart >= 0) {
            const cycle = [...stack.slice(cycleStart), target];
            const canonical = [...cycle.slice(0, -1)].sort().join('|');
            if (!seenKeys.has(canonical)) {
              seenKeys.add(canonical);
              cycles.push(cycle);
            }
          }
        } else if (!targetState) {
          dfs(target);
        }
      }

      stack.pop();
      state.set(nodeId, 'visited');
    };

    for (const fileId of fileNodes) {
      if (!state.has(fileId)) {
        dfs(fileId);
      }
    }

    return cycles;
  }

  private bfsTraversal(
    startId: string,
    direction: 'forward' | 'reverse',
    maxDepth: number
  ): string[] {
    const visited = new Set<string>([startId]);
    const result: string[] = [];
    const queue: Array<{ id: string; depth: number }> = [{ id: startId, depth: 0 }];

    while (queue.length > 0) {
      const { id, depth } = queue.shift()!;
      if (depth >= maxDepth) {
        continue;
      }

      const edges =
        direction === 'forward'
          ? this.forwardEdges.get(id) ?? []
          : this.reverseEdges.get(id) ?? [];

      for (const edge of edges) {
        const nextId = direction === 'forward' ? edge.target : edge.source;
        if (!visited.has(nextId)) {
          visited.add(nextId);
          result.push(nextId);
          queue.push({ id: nextId, depth: depth + 1 });
        }
      }
    }

    return result;
  }

  get nodeCount(): number {
    return this.nodes.size;
  }

  get edgeCount(): number {
    let count = 0;
    for (const edges of this.forwardEdges.values()) {
      count += edges.length;
    }
    return count;
  }

  getAllNodeIds(): string[] {
    return Array.from(this.nodes.keys());
  }

  getAllNodes(): GraphNode[] {
    return Array.from(this.nodes.values());
  }

  getAllEdges(): DependencyEdge[] {
    const edges: DependencyEdge[] = [];
    for (const edgeList of this.forwardEdges.values()) {
      edges.push(...edgeList);
    }
    return edges;
  }

  serialize(): SerializedGraph {
    return {
      nodes: Array.from(this.nodes.values()),
      edges: this.getAllEdges(),
      version: SCHEMA_VERSION,
    };
  }

  static deserialize(data: SerializedGraph): DependencyGraph {
    const graph = new DependencyGraph();
    for (const node of data.nodes) {
      graph.addNode(node);
    }
    for (const edge of data.edges) {
      graph.addEdge(edge.source, edge.target, edge.type, edge.metadata);
    }
    return graph;
  }

  clear(): void {
    this.nodes.clear();
    this.forwardEdges.clear();
    this.reverseEdges.clear();
  }
}
