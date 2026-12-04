import * as THREE from 'three';
import type { OrbitDepartmentId } from './ThreeAspirantOrbitScene';

interface CodeToken {
  text: string;
  color: string;
}

interface MonitorScript {
  filename: string;
  lines: CodeToken[][];
  terminalOutputs: string[];
}

const C = {
  kw: '#e879f9',    // luminous purple keywords
  fn: '#67e8f9',    // bright cyan functions/methods
  type: '#60a5fa',  // electric blue types/vars
  str: '#4ade80',   // neon green strings
  num: '#fcd34d',   // warm gold numbers/constants
  op: '#e2e8f0',    // crisp light operators/punctuation
  dim: '#94a3b8',   // soft translucent comments
};

const tk = (text: string, color: string): CodeToken => ({ text, color });

const DEPARTMENT_SCRIPTS: Record<OrbitDepartmentId, MonitorScript[]> = {
  central_orbit: [
    {
      filename: 'orbit_orchestrator.ts',
      lines: [
        [tk('async ', C.kw), tk('function ', C.kw), tk('dispatchOrbitTask', C.fn), tk('(job) {', C.op)],
        [tk('  const ', C.kw), tk('route ', C.type), tk('= ', C.op), tk('resolveDept', C.fn), tk('(job.type);', C.op)],
        [tk('  await ', C.kw), tk('agentBus.', C.type), tk('broadcast', C.fn), tk('(route, job);', C.op)],
        [tk('  const ', C.kw), tk('ack ', C.type), tk('= ', C.op), tk('await ', C.kw), tk('waitQuorum', C.fn), tk('(5);', C.num)],
        [tk('  if ', C.kw), tk('(ack.verified) ', C.type), tk('approveStage', C.fn), tk('(job.id);', C.op)],
        [tk('  return ', C.kw), tk('{ status: ', C.op), tk('"SYNCED"', C.str), tk(', ms: ', C.op), tk('42', C.num), tk(' };', C.op)],
        [tk('}', C.op)],
        [tk('// Monitor 21-agent heartbeat mesh', C.dim)],
        [tk('orbitMesh.', C.type), tk('verifyWorkflow', C.fn), tk('("TNPSC_CORE");', C.str)],
      ],
      terminalOutputs: [
        '> orbit_bus: 21/21 agents synced',
        '> workflow_router: task queued -> dept',
        '> approval_gate: verification passed',
        '> mesh_health: latency 18ms OK',
      ],
    },
  ],
  dept_question_bank: [
    {
      filename: 'mcq_generator.ts',
      lines: [
        [tk('export ', C.kw), tk('async ', C.kw), tk('function ', C.kw), tk('generateMCQs', C.fn), tk('(unit) {', C.op)],
        [tk('  const ', C.kw), tk('batch ', C.type), tk('= ', C.op), tk('await ', C.kw), tk('llm.', C.type), tk('synthesize', C.fn), tk('(unit, ', C.op), tk('25', C.num), tk(');', C.op)],
        [tk('  return ', C.kw), tk('batch.', C.type), tk('filter', C.fn), tk('(q => q.options.length === ', C.op), tk('4', C.num), tk(');', C.op)],
        [tk('}', C.op)],
        [tk('const ', C.kw), tk('valid ', C.type), tk('= ', C.op), tk('validateAnswers', C.fn), tk('(mcqs);', C.op)],
        [tk('await ', C.kw), tk('stageQuestions', C.fn), tk('(valid, ', C.op), tk('"GROUP_4"', C.str), tk(');', C.op)],
        [tk('// Enforcing TNPSC option balance', C.dim)],
        [tk('logMetric(', C.fn), tk('"mcq_ready"', C.str), tk(', valid.length);', C.op)],
      ],
      terminalOutputs: [
        '> gen_mcq: 25 items synthesized',
        '> validator: 4-option schema OK',
        '> staging: pushed to review queue',
      ],
    },
    {
      filename: 'question_validator.ts',
      lines: [
        [tk('function ', C.kw), tk('verifyQuestion', C.fn), tk('(q: MCQ) {', C.type)],
        [tk('  const ', C.kw), tk('hasKey ', C.type), tk('= ', C.op), tk('[0,1,2,3].', C.num), tk('includes', C.fn), tk('(q.ans);', C.op)],
        [tk('  const ', C.kw), tk('score ', C.type), tk('= ', C.op), tk('checkClarity', C.fn), tk('(q.stem);', C.op)],
        [tk('  if ', C.kw), tk('(!hasKey || score < ', C.op), tk('0.88', C.num), tk(') ', C.op), tk('return false;', C.kw)],
        [tk('  return ', C.kw), tk('verifyFactSource', C.fn), tk('(q.ref);', C.op)],
        [tk('}', C.op)],
        [tk('const ', C.kw), tk('ok ', C.type), tk('= ', C.op), tk('queue.', C.type), tk('map', C.fn), tk('(verifyQuestion);', C.op)],
      ],
      terminalOutputs: [
        '> verify: fact-check confidence 98.4%',
        '> schema: answer key verified',
        '> qa_pass: 0 malformed stems',
      ],
    },
    {
      filename: 'dedupe_cosine.ts',
      lines: [
        [tk('const ', C.kw), tk('THRESHOLD ', C.type), tk('= ', C.op), tk('0.91', C.num), tk(';', C.op)],
        [tk('function ', C.kw), tk('findDuplicates', C.fn), tk('(vec, index) {', C.op)],
        [tk('  const ', C.kw), tk('hits ', C.type), tk('= ', C.op), tk('index.', C.type), tk('cosineSearch', C.fn), tk('(vec, ', C.op), tk('5', C.num), tk(');', C.op)],
        [tk('  return ', C.kw), tk('hits.', C.type), tk('filter', C.fn), tk('(h => h.sim >= THRESHOLD);', C.op)],
        [tk('}', C.op)],
        [tk('const ', C.kw), tk('unique ', C.type), tk('= ', C.op), tk('pruneDupes', C.fn), tk('(candidates);', C.op)],
        [tk('// Zero duplicate MCQs guaranteed', C.dim)],
      ],
      terminalOutputs: [
        '> dedupe: scanned 14,200 vectors',
        '> cosine_sim: 2 near-dupes pruned',
        '> unique_set: 100% distinct MCQs',
      ],
    },
    {
      filename: 'insert_questions.sql',
      lines: [
        [tk('BEGIN ', C.kw), tk('TRANSACTION;', C.kw)],
        [tk('INSERT INTO ', C.kw), tk('questions_bank', C.fn), tk(' (', C.op)],
        [tk('  unit_id, stem_en, stem_ta, ans_idx', C.type)],
        [tk(') ', C.op), tk('VALUES ', C.kw), tk('($1, $2, $3, $4)', C.num)],
        [tk('ON CONFLICT ', C.kw), tk('(hash_sha256) ', C.type), tk('DO NOTHING;', C.kw)],
        [tk('UPDATE ', C.kw), tk('syllabus_stats ', C.fn), tk('SET ', C.kw), tk('total = total + ', C.op), tk('1', C.num), tk(';', C.op)],
        [tk('COMMIT;', C.kw)],
      ],
      terminalOutputs: [
        '> sql: INSERT 0 25 (11.4ms)',
        '> index: hash_sha256 conflict-free',
        '> commit: bank synced cleanly',
      ],
    },
    {
      filename: 'publish_audit.ts',
      lines: [
        [tk('async ', C.kw), tk('function ', C.kw), tk('publishBatch', C.fn), tk('(ids: string[]) {', C.type)],
        [tk('  const ', C.kw), tk('audit ', C.type), tk('= ', C.op), tk('await ', C.kw), tk('runQAChecks', C.fn), tk('(ids);', C.op)],
        [tk('  if ', C.kw), tk('(audit.errors === ', C.op), tk('0', C.num), tk(') {', C.op)],
        [tk('    await ', C.kw), tk('db.', C.type), tk('markPublished', C.fn), tk('(ids);', C.op)],
        [tk('  }', C.op)],
        [tk('  emitEvent(', C.fn), tk('"BANK_UPDATED"', C.str), tk(', ids.length);', C.op)],
        [tk('}', C.op)],
      ],
      terminalOutputs: [
        '> audit: 0 errors, 25 verified',
        '> publish: live in Question Bank',
        '> cache: CDN refreshed OK',
      ],
    },
  ],
  dept_study_notes: [
    {
      filename: 'notes_synthesizer.ts',
      lines: [
        [tk('async ', C.kw), tk('function ', C.kw), tk('buildStudyNotes', C.fn), tk('(chapter) {', C.op)],
        [tk('  const ', C.kw), tk('keyPts ', C.type), tk('= ', C.op), tk('extractKeyFacts', C.fn), tk('(chapter);', C.op)],
        [tk('  const ', C.kw), tk('md ', C.type), tk('= ', C.op), tk('formatExamNotes', C.fn), tk('(keyPts);', C.op)],
        [tk('  return ', C.kw), tk('{ title: chapter.name, md };', C.op)],
        [tk('}', C.op)],
        [tk('// Samacheer Kalvi structured summary', C.dim)],
        [tk('await ', C.kw), tk('saveDraftNotes', C.fn), tk('(unitId, md);', C.op)],
      ],
      terminalOutputs: [
        '> notes_ai: 14 key concepts mapped',
        '> summary: bullet hierarchy built',
        '> draft: staged for review',
      ],
    },
    {
      filename: 'textbook_extract.py',
      lines: [
        [tk('def ', C.kw), tk('extract_textbook', C.fn), tk('(pdf_path: str):', C.type)],
        [tk('  pages ', C.type), tk('= ', C.op), tk('ocr_stream', C.fn), tk('(pdf_path, dpi=', C.op), tk('300', C.num), tk(')', C.op)],
        [tk('  blocks ', C.type), tk('= ', C.op), tk('[clean_hdr(p) ', C.fn), tk('for ', C.kw), tk('p ', C.type), tk('in ', C.kw), tk('pages]', C.op)],
        [tk('  return ', C.kw), tk('split_lessons', C.fn), tk('(blocks)', C.op)],
        [tk('# Class 6-12 Samacheer parser', C.dim)],
        [tk('chunks ', C.type), tk('= ', C.op), tk('extract_textbook', C.fn), tk('("std10_hist.pdf")', C.str)],
      ],
      terminalOutputs: [
        '> ocr: 48 pages extracted (300dpi)',
        '> parser: 9 lessons segmented',
        '> status: clean text ready',
      ],
    },
    {
      filename: 'tamil_en_nlp.ts',
      lines: [
        [tk('function ', C.kw), tk('normalizeTamilEN', C.fn), tk('(raw: string) {', C.type)],
        [tk('  const ', C.kw), tk('nfc ', C.type), tk('= ', C.op), tk('raw.', C.type), tk('normalize', C.fn), tk('("NFC");', C.str)],
        [tk('  const ', C.kw), tk('clean ', C.type), tk('= ', C.op), tk('fixLigatures', C.fn), tk('(nfc);', C.op)],
        [tk('  return ', C.kw), tk('alignBilingual', C.fn), tk('(clean, ', C.op), tk('"ta-IN"', C.str), tk(');', C.op)],
        [tk('}', C.op)],
        [tk('const ', C.kw), tk('bilingual ', C.type), tk('= ', C.op), tk('normalizeTamilEN', C.fn), tk('(doc);', C.op)],
      ],
      terminalOutputs: [
        '> unicode: Tamil NFC normalized',
        '> align: EN <-> TA terms matched',
        '> glossary: 32 terms linked',
      ],
    },
    {
      filename: 'topic_classifier.ts',
      lines: [
        [tk('const ', C.kw), tk('SYLLABUS ', C.type), tk('= ', C.op), tk('loadRegistry', C.fn), tk('("GROUP_2");', C.str)],
        [tk('function ', C.kw), tk('classifyTopic', C.fn), tk('(text: string) {', C.type)],
        [tk('  const ', C.kw), tk('emb ', C.type), tk('= ', C.op), tk('embedText', C.fn), tk('(text);', C.op)],
        [tk('  return ', C.kw), tk('SYLLABUS.', C.type), tk('bestUnit', C.fn), tk('(emb, ', C.op), tk('0.84', C.num), tk(');', C.op)],
        [tk('}', C.op)],
        [tk('tagLesson(', C.fn), tk('classifyTopic', C.fn), tk('(lesson.body));', C.op)],
      ],
      terminalOutputs: [
        '> classifier: Unit 4 Polity (0.96)',
        '> syllabus: mapped to Group 2A',
        '> tags: 6 sub-topics assigned',
      ],
    },
    {
      filename: 'material_format.ts',
      lines: [
        [tk('export ', C.kw), tk('function ', C.kw), tk('renderStudyCard', C.fn), tk('(note) {', C.op)],
        [tk('  const ', C.kw), tk('toc ', C.type), tk('= ', C.op), tk('buildIndex', C.fn), tk('(note.sections);', C.op)],
        [tk('  const ', C.kw), tk('html ', C.type), tk('= ', C.op), tk('compileRichMD', C.fn), tk('(note.md);', C.op)],
        [tk('  return ', C.kw), tk('{ toc, html, mins: ', C.op), tk('8', C.num), tk(' };', C.op)],
        [tk('}', C.op)],
        [tk('publishNotes(', C.fn), tk('renderStudyCard', C.fn), tk('(draft));', C.op)],
      ],
      terminalOutputs: [
        '> formatter: 5 study cards built',
        '> typography: Tamil font validated',
        '> publish: Study Notes updated',
      ],
    },
  ],
  dept_mock_tests: [
    {
      filename: 'mock_builder.ts',
      lines: [
        [tk('async ', C.kw), tk('function ', C.kw), tk('composeMockTest', C.fn), tk('(cfg) {', C.op)],
        [tk('  const ', C.kw), tk('pool ', C.type), tk('= ', C.op), tk('await ', C.kw), tk('fetchByWeight', C.fn), tk('(cfg.units);', C.op)],
        [tk('  const ', C.kw), tk('paper ', C.type), tk('= ', C.op), tk('balanceDiff', C.fn), tk('(pool, ', C.op), tk('200', C.num), tk(');', C.op)],
        [tk('  return ', C.kw), tk('{ examId: cfg.id, paper };', C.op)],
        [tk('}', C.op)],
        [tk('// 200-Q TNPSC blueprint assembly', C.dim)],
      ],
      terminalOutputs: [
        '> mock_gen: 200 Qs assembled',
        '> blueprint: GS 100 + Tamil 100',
        '> difficulty: 30/50/20 balanced',
      ],
    },
    {
      filename: 'random_sampler.ts',
      lines: [
        [tk('function ', C.kw), tk('stratifiedPick', C.fn), tk('(bank, count) {', C.op)],
        [tk('  const ', C.kw), tk('shuffled ', C.type), tk('= ', C.op), tk('fisherYates', C.fn), tk('(bank);', C.op)],
        [tk('  const ', C.kw), tk('seen ', C.type), tk('= ', C.op), tk('new ', C.kw), tk('Set<string>();', C.type)],
        [tk('  return ', C.kw), tk('pickUnique', C.fn), tk('(shuffled, seen, count);', C.op)],
        [tk('}', C.op)],
        [tk('const ', C.kw), tk('setA ', C.type), tk('= ', C.op), tk('stratifiedPick', C.fn), tk('(pool, ', C.op), tk('100', C.num), tk(');', C.op)],
      ],
      terminalOutputs: [
        '> sampler: Fisher-Yates seed OK',
        '> coverage: all 10 units hit',
        '> overlap: 0% repeat vs prev test',
      ],
    },
    {
      filename: 'exam_timer_score.ts',
      lines: [
        [tk('const ', C.kw), tk('DURATION_SEC ', C.type), tk('= ', C.op), tk('10800', C.num), tk('; // 3 hrs', C.dim)],
        [tk('function ', C.kw), tk('gradeSubmission', C.fn), tk('(ans, key) {', C.op)],
        [tk('  let ', C.kw), tk('marks ', C.type), tk('= ', C.op), tk('0', C.num), tk(';', C.op)],
        [tk('  for ', C.kw), tk('(const ', C.kw), tk('q ', C.type), tk('of ', C.kw), tk('ans) ', C.op), tk('if ', C.kw), tk('(q.v === key[q.i]) marks += ', C.op), tk('1.5', C.num), tk(';', C.op)],
        [tk('  return ', C.kw), tk('{ marks, max: ', C.op), tk('300', C.num), tk(' };', C.op)],
        [tk('}', C.op)],
      ],
      terminalOutputs: [
        '> timer: 180m sync precision OK',
        '> grader: 1.5 marks/Q verified',
        '> cutoff: 165/300 benchmark set',
      ],
    },
    {
      filename: 'perf_analytics.ts',
      lines: [
        [tk('function ', C.kw), tk('computeMetrics', C.fn), tk('(attempts) {', C.op)],
        [tk('  const ', C.kw), tk('acc ', C.type), tk('= ', C.op), tk('calcAccuracy', C.fn), tk('(attempts);', C.op)],
        [tk('  const ', C.kw), tk('pct ', C.type), tk('= ', C.op), tk('rankPercentile', C.fn), tk('(acc);', C.op)],
        [tk('  const ', C.kw), tk('weak ', C.type), tk('= ', C.op), tk('findWeakUnits', C.fn), tk('(attempts);', C.op)],
        [tk('  return ', C.kw), tk('{ acc, pct, weak };', C.op)],
        [tk('}', C.op)],
      ],
      terminalOutputs: [
        '> analytics: accuracy 84.2%',
        '> rank: top 92nd percentile',
        '> insight: Unit 8 flagged focus',
      ],
    },
    {
      filename: 'result_processor.ts',
      lines: [
        [tk('async ', C.kw), tk('function ', C.kw), tk('finalizeResult', C.fn), tk('(subId) {', C.op)],
        [tk('  const ', C.kw), tk('sheet ', C.type), tk('= ', C.op), tk('buildMarkList', C.fn), tk('(subId);', C.op)],
        [tk('  await ', C.kw), tk('storeReport', C.fn), tk('(sheet);', C.op)],
        [tk('  return ', C.kw), tk('notifyStudent', C.fn), tk('(sheet.uid, ', C.op), tk('"READY"', C.str), tk(');', C.op)],
        [tk('}', C.op)],
        [tk('// Instant leaderboard & marklist', C.dim)],
      ],
      terminalOutputs: [
        '> result: marklist generated',
        '> leaderboard: ranks updated',
        '> status: mock test published',
      ],
    },
  ],
  dept_previous_papers: [
    {
      filename: 'pyq_pdf_extract.py',
      lines: [
        [tk('def ', C.kw), tk('extract_pyq_pdf', C.fn), tk('(file: str):', C.type)],
        [tk('  doc ', C.type), tk('= ', C.op), tk('fitz.open', C.fn), tk('(file)', C.op)],
        [tk('  raw ', C.type), tk('= ', C.op), tk('[p.get_text("blocks") ', C.fn), tk('for ', C.kw), tk('p ', C.type), tk('in ', C.kw), tk('doc]', C.op)],
        [tk('  return ', C.kw), tk('merge_columns', C.fn), tk('(raw)', C.op)],
        [tk('# TNPSC 2018-2025 PDF ingest', C.dim)],
        [tk('pages ', C.type), tk('= ', C.op), tk('extract_pyq_pdf', C.fn), tk('("tnpsc_2024.pdf")', C.str)],
      ],
      terminalOutputs: [
        '> pdf_io: 2024 Group 4 loaded',
        '> layout: 2-column blocks merged',
        '> text: 200 questions detected',
      ],
    },
    {
      filename: 'paper_parser.ts',
      lines: [
        [tk('const ', C.kw), tk('Q_RE ', C.type), tk('= ', C.op), tk('/^(\\d{1,3})\\.\\s+(.+)/gm;', C.str)],
        [tk('function ', C.kw), tk('parsePaperItems', C.fn), tk('(text: string) {', C.type)],
        [tk('  const ', C.kw), tk('items ', C.type), tk('= ', C.op), tk('splitByRegex', C.fn), tk('(text, Q_RE);', C.op)],
        [tk('  return ', C.kw), tk('items.', C.type), tk('map', C.fn), tk('(extractOptionsABCD);', C.op)],
        [tk('}', C.op)],
        [tk('const ', C.kw), tk('parsed ', C.type), tk('= ', C.op), tk('parsePaperItems', C.fn), tk('(raw);', C.op)],
      ],
      terminalOutputs: [
        '> parser: Q1..Q200 structured',
        '> options: (A)(B)(C)(D) matched',
        '> integrity: 0 missing items',
      ],
    },
    {
      filename: 'pyq_classifier.ts',
      lines: [
        [tk('function ', C.kw), tk('tagHistoricalQ', C.fn), tk('(q: PYQ) {', C.type)],
        [tk('  const ', C.kw), tk('subj ', C.type), tk('= ', C.op), tk('detectSubject', C.fn), tk('(q.stem);', C.op)],
        [tk('  const ', C.kw), tk('yr ', C.type), tk('= ', C.op), tk('q.examYear || ', C.op), tk('2024', C.num), tk(';', C.op)],
        [tk('  return ', C.kw), tk('{ ...q, subj, yr, group: ', C.op), tk('"G1"', C.str), tk(' };', C.op)],
        [tk('}', C.op)],
        [tk('batch.', C.type), tk('forEach', C.fn), tk('(tagHistoricalQ);', C.op)],
      ],
      terminalOutputs: [
        '> tagger: History / Polity / Sci',
        '> year_map: 2019-2025 indexed',
        '> syllabus: unit links verified',
      ],
    },
    {
      filename: 'key_verifier.ts',
      lines: [
        [tk('async ', C.kw), tk('function ', C.kw), tk('verifyOfficialKey', C.fn), tk('(q, key) {', C.op)],
        [tk('  const ', C.kw), tk('match ', C.type), tk('= ', C.op), tk('q.ans === key[q.num];', C.type)],
        [tk('  if ', C.kw), tk('(!match) ', C.op), tk('flagDiscrepancy', C.fn), tk('(q.num);', C.op)],
        [tk('  return ', C.kw), tk('{ num: q.num, verified: match };', C.op)],
        [tk('}', C.op)],
        [tk('// Cross-check TNPSC tentative/final key', C.dim)],
      ],
      terminalOutputs: [
        '> key_check: 200/200 matched',
        '> official_key: TNPSC final synced',
        '> flags: 0 discrepancies',
      ],
    },
    {
      filename: 'trend_analysis.ts',
      lines: [
        [tk('function ', C.kw), tk('analyzeTrends', C.fn), tk('(papers: PYQ[]) {', C.type)],
        [tk('  const ', C.kw), tk('freq ', C.type), tk('= ', C.op), tk('groupByTopic', C.fn), tk('(papers);', C.op)],
        [tk('  const ', C.kw), tk('hot ', C.type), tk('= ', C.op), tk('topHighYield', C.fn), tk('(freq, ', C.op), tk('15', C.num), tk(');', C.op)],
        [tk('  return ', C.kw), tk('{ hot, years: ', C.op), tk('7', C.num), tk(' };', C.op)],
        [tk('}', C.op)],
        [tk('publishArchive(', C.fn), tk('analyzeTrends', C.fn), tk('(allPYQ));', C.op)],
      ],
      terminalOutputs: [
        '> trends: 7-yr weightage computed',
        '> high_yield: 15 hot topics found',
        '> archive: PYQ portal updated',
      ],
    },
  ],
};

export interface LiveCodingMonitorHandle {
  texture: THREE.CanvasTexture;
  update: (timeSec: number) => void;
}

/**
 * Creates an offscreen 2D CanvasTexture rendering a live developer IDE / terminal
 * with progressive syntax-highlighted typing, upward scrolling, blinking cursor,
 * terminal output, and a LIVE CODING indicator.
 */
export function createLiveCodingMonitorTexture(
  deptId: OrbitDepartmentId,
  agentIndex: number,
  accentHex: number
): LiveCodingMonitorHandle {
  const width = 256;
  const height = 144;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  const scripts = DEPARTMENT_SCRIPTS[deptId] || DEPARTMENT_SCRIPTS.central_orbit;
  const script = scripts[agentIndex % scripts.length];
  const accentCss = `#${accentHex.toString(16).padStart(6, '0')}`;

  // Independent timing offsets so every monitor animates asynchronously
  const phaseOffset = (agentIndex * 3.7 + (deptId.length % 5) * 2.1) % 19;
  const charsPerSec = 15 + ((agentIndex * 7 + deptId.charCodeAt(5)) % 9); // 15..23 chars/sec

  // Precompute plain-text lengths of each line for fast typing progress math
  const lineLengths = script.lines.map((tokens) =>
    tokens.reduce((sum, t) => sum + t.text.length, 0)
  );
  const totalLines = script.lines.length;
  const visibleLines = 6;
  const lineHeight = 13.5;

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;

  const drawFrame = (timeSec: number) => {
    if (!ctx) return;
    const localTime = timeSec + phaseOffset;

    // Total characters typed continuously across an infinite scrolling cycle
    const totalCharsTyped = Math.floor(localTime * charsPerSec);
    // Compute which virtual line we are currently typing (with brief pause per line)
    let remaining = totalCharsTyped;
    let virtualLine = 0;
    let activeCharCount = 0;

    // Fast modulo over one full script cycle so loop stays bounded and smooth
    const cycleCost = lineLengths.reduce((acc, len) => acc + len + 6, 0);
    const completedCycles = Math.floor(remaining / cycleCost);
    remaining = remaining % cycleCost;

    for (let i = 0; i < totalLines; i++) {
      const cost = lineLengths[i] + 6; // +6 pause ticks at end of each line
      if (remaining < cost) {
        virtualLine = completedCycles * totalLines + i;
        activeCharCount = Math.min(lineLengths[i], remaining);
        break;
      }
      remaining -= cost;
    }

    // 1. TRUE TRANSPARENT HOLOGRAPHIC GLASS (90% transparent — ZERO opaque black/navy fill!)
    ctx.clearRect(0, 0, width, height);

    // Ultra-light translucent glass tint (~9% opacity so office & agents show cleanly through)
    ctx.fillStyle = 'rgba(14, 44, 82, 0.09)';
    ctx.fillRect(1, 1, width - 2, height - 2);

    // Subtle diagonal glass specular reflection streak from office lighting
    const reflection = ctx.createLinearGradient(0, 0, width * 0.85, height);
    reflection.addColorStop(0.0, 'rgba(224, 242, 254, 0.14)');
    reflection.addColorStop(0.22, 'rgba(125, 211, 252, 0.04)');
    reflection.addColorStop(0.48, 'rgba(255, 255, 255, 0.0)');
    reflection.addColorStop(0.75, 'rgba(56, 189, 248, 0.06)');
    reflection.addColorStop(1.0, 'rgba(192, 132, 252, 0.08)');
    ctx.fillStyle = reflection;
    ctx.fillRect(1, 1, width - 2, height - 2);

    // Thin glowing holographic border outline matching department accent
    ctx.strokeStyle = accentCss;
    ctx.lineWidth = 1.6;
    ctx.strokeRect(1.5, 1.5, width - 3, height - 3);

    // Crisp illuminated corner brackets for futuristic glass frame look
    const corner = 10;
    ctx.strokeStyle = '#e0f2fe';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    // Top-left
    ctx.moveTo(2, corner); ctx.lineTo(2, 2); ctx.lineTo(corner, 2);
    // Top-right
    ctx.moveTo(width - corner, 2); ctx.lineTo(width - 2, 2); ctx.lineTo(width - 2, corner);
    // Bottom-left
    ctx.moveTo(2, height - corner); ctx.lineTo(2, height - 2); ctx.lineTo(corner, height - 2);
    // Bottom-right
    ctx.moveTo(width - corner, height - 2); ctx.lineTo(width - 2, height - 2); ctx.lineTo(width - 2, height - corner);
    ctx.stroke();

    // 2. Translucent Holographic Header Strip (no opaque bar)
    ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
    ctx.fillRect(2, 2, width - 4, 16);
    ctx.fillStyle = accentCss;
    ctx.globalAlpha = 0.55;
    ctx.fillRect(2, 18, width - 4, 1);
    ctx.globalAlpha = 1;

    // Filename with subtle glow
    ctx.shadowColor = 'rgba(56, 189, 248, 0.75)';
    ctx.shadowBlur = 4;
    ctx.font = 'bold 8.5px Consolas, "Courier New", monospace';
    ctx.fillStyle = '#e0f2fe';
    ctx.fillText(script.filename, 9, 13);

    // LIVE status indicator pill (translucent with pulsing emerald dot)
    const pulse = 0.55 + 0.45 * Math.sin(localTime * 5.2);
    ctx.fillStyle = 'rgba(14, 165, 233, 0.16)';
    ctx.fillRect(width - 44, 4, 38, 11);
    ctx.strokeStyle = accentCss;
    ctx.lineWidth = 0.9;
    ctx.strokeRect(width - 44, 4, 38, 11);
    ctx.fillStyle = `rgba(74, 222, 128, ${pulse.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(width - 38, 9.5, 2.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = 'bold 7.5px Consolas, monospace';
    ctx.fillStyle = '#f0f9ff';
    ctx.fillText('LIVE', width - 32, 12);

    // 3. Subtle translucent gutter divider line
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(125, 211, 252, 0.22)';
    ctx.fillRect(22, 19, 1, 91);

    // 4. Scrolling Luminous Syntax-Highlighted Code Editor
    const firstVisibleVirtual = Math.max(0, virtualLine - (visibleLines - 1));
    ctx.font = 'bold 9.5px Consolas, "Courier New", monospace';

    for (let row = 0; row < visibleLines; row++) {
      const vLineIdx = firstVisibleVirtual + row;
      if (vLineIdx > virtualLine) break;
      const y = 31 + row * lineHeight;
      const isActiveLine = vLineIdx === virtualLine;

      // Subtle luminous highlight band on the actively typing line
      if (isActiveLine) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
        ctx.fillRect(23, y - 9.5, width - 26, lineHeight - 1);
      }

      // Line number
      const displayNum = String((vLineIdx % 99) + 1).padStart(2, ' ');
      ctx.shadowBlur = 0;
      ctx.fillStyle = isActiveLine ? '#bae6fd' : 'rgba(148, 163, 184, 0.85)';
      ctx.fillText(displayNum, 5, y);

      // Render luminous tokens (progressively clipped on the active line)
      const tokens = script.lines[vLineIdx % totalLines];
      let x = 27;
      let charsLeft = isActiveLine ? activeCharCount : 999;

      ctx.shadowColor = 'rgba(15, 23, 42, 0.85)';
      ctx.shadowBlur = 3;
      for (const token of tokens) {
        if (charsLeft <= 0) break;
        const slice = token.text.slice(0, charsLeft);
        ctx.fillStyle = token.color;
        ctx.fillText(slice, x, y);
        x += ctx.measureText(slice).width;
        charsLeft -= slice.length;
      }

      // Blinking neon cursor on active line
      if (isActiveLine && Math.floor(localTime * 3.2) % 2 === 0) {
        ctx.shadowColor = '#38bdf8';
        ctx.shadowBlur = 6;
        ctx.fillStyle = '#67e8f9';
        ctx.fillRect(Math.min(x + 1, width - 8), y - 8.5, 5, 10);
      }
    }

    // 5. Translucent Holographic Execution Log Footer (no opaque dark box)
    const termY = 111;
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(14, 44, 82, 0.14)';
    ctx.fillRect(2, termY, width - 4, height - termY - 2);
    ctx.fillStyle = accentCss;
    ctx.globalAlpha = 0.65;
    ctx.fillRect(2, termY, width - 4, 1);
    ctx.globalAlpha = 1;

    const outIdx = Math.floor(localTime * 0.55) % script.terminalOutputs.length;
    const prevOutIdx = (outIdx + script.terminalOutputs.length - 1) % script.terminalOutputs.length;

    ctx.font = 'bold 8px Consolas, "Courier New", monospace';
    ctx.shadowColor = 'rgba(15, 23, 42, 0.9)';
    ctx.shadowBlur = 3;
    ctx.fillStyle = 'rgba(186, 230, 253, 0.72)';
    ctx.fillText(script.terminalOutputs[prevOutIdx], 7, termY + 11);
    ctx.fillStyle = '#4ade80';
    ctx.fillText(script.terminalOutputs[outIdx], 7, termY + 23);

    // Small animated execution progress bar in bottom-right
    const barW = 34;
    const prog = (localTime * 0.45) % 1;
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.fillRect(width - barW - 7, termY + 17, barW, 3.5);
    ctx.fillStyle = accentCss;
    ctx.fillRect(width - barW - 7, termY + 17, Math.max(4, barW * prog), 3.5);

    texture.needsUpdate = true;
  };

  // Render initial frame immediately so monitor is populated on frame 1
  drawFrame(0);

  return { texture, update: drawFrame };
}
