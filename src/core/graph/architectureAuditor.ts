// ============================================================================
// Orchid — Architecture & Blast-Radius Auditor
// ============================================================================
// Deterministic codebase health & impact analysis over ProjectIndex + Graph:
//   - Blast Radius / Impact analysis for any file or symbol node
//   - Circular file import detection
//   - Unused local & package imports
//   - Unreferenced exported symbols (dead-code candidates)
//   - Coupling hotspots (fan-in / fan-out)
// ============================================================================

import { ComponentType } from '../types';
import { ProjectIndex } from '../knowledge/projectIndex';
import { DependencyGraph } from './dependencyGraph';

export interface ImpactNode {
  id: string;
  label: string;
  filePath: string;
  kind: string;
  componentType?: ComponentType;
  depth: number;
}

export interface ImpactReport {
  targetId: string;
  targetLabel: string;
  targetFilePath?: string;
  directDependents: ImpactNode[];
  transitiveDependents: ImpactNode[];
  impactedFiles: string[];
  impactedEntryPoints: string[];
  impactedTests: string[];
  riskLevel: 'low' | 'medium' | 'high';
}

export interface UnusedImportFinding {
  filePath: string;
  source: string;
  specifiers: string[];
}

export interface DeadExportFinding {
  filePath: string;
  symbolName: string;
  symbolKind: string;
  startLine: number;
}

export interface CouplingHotspot {
  filePath: string;
  componentType: ComponentType;
  fanIn: number;
  fanOut: number;
  totalCoupling: number;
}

export interface ArchitectureAuditReport {
  totalFiles: number;
  totalSymbols: number;
  totalEdges: number;
  cycles: string[][];
  unusedImports: UnusedImportFinding[];
  deadExports: DeadExportFinding[];
  hotspots: CouplingHotspot[];
}

const ENTRY_TYPES = new Set<ComponentType>(['main', 'controller', 'gateway', 'handler']);

export class ArchitectureAuditor {
  /**
   * Computes direct and transitive dependents (blast radius) of a file or symbol node.
   */
  static analyzeImpact(
    targetNodeId: string,
    index: ProjectIndex,
    graph: DependencyGraph,
    maxDepth: number = 4
  ): ImpactReport {
    const targetNode = graph.getNode(targetNodeId);
    const targetLabel = targetNode?.label ?? targetNodeId;
    const targetFilePath = targetNode?.filePath;

    if (!targetNode) {
      return {
        targetId: targetNodeId,
        targetLabel,
        targetFilePath,
        directDependents: [],
        transitiveDependents: [],
        impactedFiles: [],
        impactedEntryPoints: [],
        impactedTests: [],
        riskLevel: 'low',
      };
    }

    // BFS reverse edges tracking exact hop depth
    const visited = new Set<string>([targetNodeId]);
    const queue: Array<{ id: string; depth: number }> = [{ id: targetNodeId, depth: 0 }];
    const directDependents: ImpactNode[] = [];
    const transitiveDependents: ImpactNode[] = [];
    const impactedFileSet = new Set<string>();

    while (queue.length > 0) {
      const { id, depth } = queue.shift()!;
      if (depth >= maxDepth) continue;

      for (const edge of graph.getIncomingEdges(id)) {
        const srcId = edge.source;
        if (visited.has(srcId)) continue;
        visited.add(srcId);

        const node = graph.getNode(srcId);
        const nextDepth = depth + 1;
        if (node) {
          const entry: ImpactNode = {
            id: node.id,
            label: node.label,
            filePath: node.filePath ?? '',
            kind: node.kind,
            componentType: node.componentType,
            depth: nextDepth,
          };
          if (nextDepth === 1) {
            directDependents.push(entry);
          } else {
            transitiveDependents.push(entry);
          }
          if (node.filePath && node.filePath !== targetFilePath) {
            impactedFileSet.add(node.filePath);
          }
        }
        queue.push({ id: srcId, depth: nextDepth });
      }
    }

    const impactedFiles = Array.from(impactedFileSet).sort();
    const impactedEntryPoints: string[] = [];
    const impactedTests: string[] = [];

    for (const fp of impactedFiles) {
      const meta = index.getFile(fp);
      if (!meta) continue;
      if (ENTRY_TYPES.has(meta.fileType)) {
        impactedEntryPoints.push(fp);
      } else if (meta.fileType === 'test') {
        impactedTests.push(fp);
      }
    }

    const riskLevel: ImpactReport['riskLevel'] =
      impactedFiles.length >= 6 || impactedEntryPoints.length >= 2
        ? 'high'
        : impactedFiles.length >= 2 || impactedEntryPoints.length === 1
          ? 'medium'
          : 'low';

    return {
      targetId: targetNodeId,
      targetLabel,
      targetFilePath,
      directDependents,
      transitiveDependents,
      impactedFiles,
      impactedEntryPoints,
      impactedTests,
      riskLevel,
    };
  }

  /**
   * Runs a full codebase health audit across cycles, unused imports, dead exports, and hotspots.
   */
  static auditArchitecture(
    index: ProjectIndex,
    graph: DependencyGraph
  ): ArchitectureAuditReport {
    const cycles = graph
      .findImportCycles()
      .map((cycle) => cycle.map((id) => id.replace(/^file:/, '')));

    const unusedImports: UnusedImportFinding[] = [];
    const deadExports: DeadExportFinding[] = [];
    const hotspots: CouplingHotspot[] = [];

    const reExportedTargets = new Set<string>();
    for (const file of index.getAllFiles()) {
      for (const exp of file.exports) {
        if (exp.isReExport && exp.name !== '*') {
          reExportedTargets.add(exp.name);
        }
      }
    }

    for (const file of index.getAllFiles()) {
      // 1. Unused imports
      for (const imp of file.imports) {
        if (imp.isUnused && imp.specifiers.length > 0) {
          unusedImports.push({
            filePath: file.filePath,
            source: imp.source,
            specifiers: imp.specifiers,
          });
        }
      }

      // 2. Dead/unreferenced exported symbols (ignore entry points & test files)
      const skipDeadCheck = file.fileType === 'main' || file.fileType === 'test';
      if (!skipDeadCheck) {
        for (const sym of file.symbols) {
          if (!sym.isExported || sym.parentSymbol) continue;
          if (reExportedTargets.has(sym.name)) continue;

          const nodeId = `symbol:${sym.id}`;
          const incoming = graph
            .getIncomingEdges(nodeId)
            .filter((e) => e.type !== 'EXPORTS' && e.type !== 'CONTAINS');

          // Also check if any file imports the containing file via namespace/default import
          const fileIncoming = graph
            .getIncomingEdges(`file:${file.filePath}`)
            .filter((e) => e.type === 'IMPORTS');

          if (incoming.length === 0) {
            // Check if symbol is referenced by name in calls from another file
            const symRefs = fileIncoming.some((edge) => {
              const callerFile = index.getFile(edge.source.replace(/^file:/, ''));
              return callerFile?.imports.some(
                (i) =>
                  i.resolvedPath === file.filePath &&
                  (i.isNamespace || i.specifiers.includes(sym.name))
              );
            });

            if (!symRefs) {
              deadExports.push({
                filePath: file.filePath,
                symbolName: sym.name,
                symbolKind: sym.kind,
                startLine: sym.startLine,
              });
            }
          }
        }
      }

      // 3. Coupling hotspots
      const fileNodeId = `file:${file.filePath}`;
      const fanIn = graph
        .getIncomingEdges(fileNodeId)
        .filter((e) => e.type === 'IMPORTS').length;
      const fanOut = graph
        .getOutgoingEdges(fileNodeId)
        .filter((e) => e.type === 'IMPORTS').length;

      if (fanIn + fanOut > 0) {
        hotspots.push({
          filePath: file.filePath,
          componentType: file.fileType,
          fanIn,
          fanOut,
          totalCoupling: fanIn + fanOut,
        });
      }
    }

    hotspots.sort((a, b) => b.totalCoupling - a.totalCoupling);

    return {
      totalFiles: index.totalFiles,
      totalSymbols: index.totalSymbols,
      totalEdges: graph.edgeCount,
      cycles,
      unusedImports,
      deadExports,
      hotspots: hotspots.slice(0, 15),
    };
  }
}
