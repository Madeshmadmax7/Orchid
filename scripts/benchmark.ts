import * as fs from 'fs';
import * as path from 'path';
import { ProjectIndex } from '../src/core/knowledge/projectIndex';
import { QueryRouter } from '../src/core/retrieval/queryRouter';
import { SymbolRetriever } from '../src/core/retrieval/symbolRetriever';
import { GraphRetriever } from '../src/core/retrieval/graphRetriever';
import { HybridRetriever } from '../src/core/retrieval/hybridRetriever';
import { ContextRanker } from '../src/core/retrieval/contextRanker';
import { ContextCompressor } from '../src/core/retrieval/contextCompressor';
import { CallFrequencyAnalyzer } from '../src/core/retrieval/callFrequencyAnalyzer';
import { analyzeFile } from '../src/core/analyzer/fileAnalyzer';
import { buildGraph } from '../src/core/graph/graphBuilder';
import { FileMetadata } from '../src/core/types';

async function runBenchmark() {
  console.log('Indexing core Orchid modules for benchmark...');

  const rootPath = path.resolve(__dirname, '..');
  const projectIndex = new ProjectIndex();

  const testFiles = [
    'src/adapters/vscode/chatParticipant.ts',
    'src/core/retrieval/hybridRetriever.ts',
    'src/core/retrieval/contextCompressor.ts',
  ];

  const fileMetas: FileMetadata[] = [];
  for (const rel of testFiles) {
    const full = path.join(rootPath, rel);
    if (fs.existsSync(full)) {
      const content = fs.readFileSync(full, 'utf8');
      const meta = analyzeFile(rel, content, 'typescript');
      projectIndex.addFile(meta);
      fileMetas.push(meta);
    }
  }

  const graph = buildGraph(fileMetas);
  const callFilter = new CallFrequencyAnalyzer(projectIndex);
  const router = new QueryRouter(projectIndex);
  const symbolRetriever = new SymbolRetriever(projectIndex);
  const graphRetriever = new GraphRetriever(graph, projectIndex);
  const hybridRetriever = new HybridRetriever(
    symbolRetriever,
    graphRetriever,
    undefined,
    projectIndex
  );
  const ranker = new ContextRanker(projectIndex);
  const compressor = new ContextCompressor(callFilter);

  const queries = [
    'How does ContextCompressor enforce token limits?',
    'What dependencies does chatParticipant use?',
    'Explain the mergeContext logic in HybridRetriever',
  ];

  console.log('\n======================================================');
  console.log(' ORCHID vs RAW FILES CONTEXT BENCHMARK');
  console.log('======================================================\n');

  for (const q of queries) {
    const parsed = router.parseQuery(q);
    const retrieved = hybridRetriever.retrieve(parsed);
    const ranked = ranker.rank(retrieved, parsed);
    const compressionResult = compressor.compress(ranked, 5000, parsed.intent);
    const orchidTokens = compressionResult.tokenCount;

    const usedFiles = new Set(ranked.map((c) => c.filePath));
    let baselineChars = 0;
    for (const rel of usedFiles) {
      const full = path.join(rootPath, rel);
      if (fs.existsSync(full)) {
        baselineChars += fs.readFileSync(full, 'utf8').length;
      }
    }
    const baselineTokens = Math.max(1, Math.ceil(baselineChars / 4));
    const savings = (((baselineTokens - orchidTokens) / baselineTokens) * 100).toFixed(1);

    console.log(`Query: "${q}"`);
    console.log(`  Relevant Files Retrieved: ${usedFiles.size}`);
    console.log(`  Baseline Tokens (Full Files) : ${baselineTokens}`);
    console.log(`  Orchid Optimized Tokens      : ${orchidTokens}`);
    console.log(`  Token Reduction              : ${savings}%\n`);
  }
}

runBenchmark().catch(console.error);
