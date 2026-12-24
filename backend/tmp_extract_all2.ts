import 'dotenv/config';
import { UnifiedLessonMappingService } from './src/services/unifiedLessonMappingService';

async function main() {
  console.log('=== RE-EVALUATE ALREADY EXTRACTED TEXTBOOKS (#1667, #1725, #1759) ===');
  const initReEval = await UnifiedLessonMappingService.reEvaluateAllPendingAgainstExtracted({
    includeRetryableFailed: true,
    limit: 1000,
  });
  console.log('Initial re-eval:', initReEval);

  let jobId: string | undefined;
  let totalProcessed = 0;
  let totalSucceeded = 0;
  let totalFailed = 0;
  let totalPages = 0;

  while (true) {
    const batch = await UnifiedLessonMappingService.runResumableExtractionAndRemappingBatch({
      mode: 'blocking_first',
      batchSize: 8,
      concurrency: 3,
      jobId,
      processAllPages: true,
      onProgress: (ev) => {
        if (ev.error) {
          console.error(`[FAIL] TB #${ev.textbookId} (${ev.bookName}): ${ev.error}`);
        } else {
          console.log(`[OK] (${ev.index}/${ev.totalInBatch}) TB #${ev.textbookId} (${ev.bookName}): ${ev.pagesProcessed} pages -> +${ev.mappingsMapped} mapped, +${ev.mappingsNeedsReview} review`);
        }
      },
    });
    jobId = batch.jobId;
    totalProcessed += batch.processedPdfs;
    totalSucceeded += batch.succeededPdfs;
    totalFailed += batch.failedPdfs;
    totalPages += batch.pagesProcessed;
    console.log(`Checkpoint [${jobId}]: processed=${totalProcessed}, ok=${totalSucceeded}, failed=${totalFailed}, pages=${totalPages}, remaining=${batch.remainingPdfs}`);
    if (!batch.hasMore || batch.processedPdfs === 0) break;
  }

  console.log('=== FINAL RE-EVALUATION OF PENDING & RETRYABLE MAPPINGS ===');
  const finalReEval = await UnifiedLessonMappingService.reEvaluateAllPendingAgainstExtracted({
    includeRetryableFailed: true,
    limit: 2500,
  });
  console.log('Final re-evaluation:', finalReEval);

  const afterProg = await UnifiedLessonMappingService.getExtractionAndMappingProgress();
  console.log('=== FINAL EXTRACTION & MAPPING REPORT ===');
  console.log(JSON.stringify({
    jobId,
    batchTotals: { totalProcessed, totalSucceeded, totalFailed, totalPages },
    progress: {
      totalActivePdfs: afterProg.totalActivePdfs,
      extractedPdfs: afterProg.extractedPdfs,
      pendingPdfs: afterProg.pendingPdfs,
      blockingPendingPdfs: afterProg.blockingPendingPdfs,
      failedPdfs: afterProg.failedPdfs,
      totalExtractedPages: afterProg.totalExtractedPages,
    },
    statistics: afterProg.statistics,
  }, null, 2));

  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
