import dotenv from 'dotenv';
dotenv.config({ path: '.env' });

import assert from 'node:assert/strict';
import http from 'node:http';
import pool from '../db';
import {
  AISkillRegistryService,
  ULTIMATE_TEXTBOOK_SKILL_ID,
  ULTIMATE_TEXTBOOK_SKILL_NAME,
} from '../services/ai/ai-skill-registry.service';
import { analyzeLessonIntelligence, extractBookBackQuestions } from '../services/tnpscQuestionIntelligenceService';
import { tnpscEliteMcqSkillService } from '../services/tnpscEliteMcqSkillService';
import { resetBreakerForTests } from '../services/circuitBreakerService';

const SAMPLE_TEXTBOOK_CONTENT = `
[PDF Page 5]
1.1 Measurements and SI Units
Physics is the study of nature and natural phenomena. Measurement is the comparison of an unknown quantity with a known standard quantity.
In 1960, the General Conference on Weights and Measures adopted the International System of Units (SI).
The seven base SI quantities are Length (metre, m), Mass (kilogram, kg), Time (second, s), Electric current (ampere, A), Thermodynamic temperature (kelvin, K), Amount of substance (mole, mol), and Luminous intensity (candela, cd).

[PDF Page 6]
1.2 Length, Parallax Method and Vernier Caliper
One astronomical unit (AU) is the average distance between the Earth and the Sun, equal to 1.496 x 10^11 m.
One light year is the distance travelled by light in vacuum in one year, equal to 9.46 x 10^15 m.
One parsec is 3.08 x 10^16 m (approximately 3.26 light years).
Parallax error occurs when the eye is not positioned vertically above the scale reading.

[PDF Page 7]
Table 1.1 Derived SI Units
Area = m^2, Volume = m^3, Density = kg/m^3, Velocity = m/s, Acceleration = m/s^2, Force = newton (N = kg m/s^2), Pressure = pascal (Pa = N/m^2).
Example 1.1: Convert 72 km/h into m/s. Solution: 72 x (5/18) = 20 m/s.
Do You Know? A micrometer screw gauge measures thickness up to 0.01 mm least count, while a vernier caliper has least count 0.01 cm (0.1 mm).

[PDF Page 8]
1.3 Mass, Weight and Time
Mass is the quantity of matter contained in a body and remains constant everywhere in the universe. Its SI unit is kilogram (kg).
Weight is the gravitational force acting on a body (W = mg) and varies with acceleration due to gravity g. Its SI unit is newton (N).
Atomic clocks operate using periodic vibrations of cesium-133 atoms.

[PDF Page 9]
Evaluation
I. Choose the Correct Answer
1. The SI unit of luminous intensity is
a) ampere  b) candela  c) mole  d) kelvin
2. Which instrument has a least count of 0.01 mm?
a) Metre scale  b) Vernier caliper  c) Screw gauge  d) Beam balance
II. Fill in the Blanks
1. One astronomical unit is equal to __________.
III. Think and Answer
1. Why does weight of an astronaut change on the Moon while mass remains constant?
`;

const EXTRA_TEXTBOOK_LINES = [
  'Prefix kilo represents factor thousand in metric unit conversions.',
  'Prefix milli represents one thousandth part of a base metre.',
  'Prefix micro denotes one millionth fraction in microscopic length scales.',
  'Prefix nano denotes one billionth scale used in nanotechnology measurements.',
  'Clinical thermometer measures human body temperature in degree Celsius.',
  'Laboratory thermometer uses mercury expansion inside capillary glass tube.',
  'Beam balance compares unknown object mass against calibrated standard weights.',
  'Spring balance measures gravitational pull acting vertically on suspended mass.',
  'Digital balance displays electronic mass readings up to milligram precision.',
  'Stop clock records elapsed time intervals during laboratory pendulum experiments.',
  'Sundial estimates daytime hours using shadow cast by sunlight.',
  'Sand clock measures fixed intervals through falling fine dry silica grains.',
  'Water clock tracks time via steady liquid outflow from graduated vessel.',
  'Quartz clock relies on piezoelectric crystal oscillation frequency stability.',
  'Simple pendulum oscillation period depends on effective string length.',
  'Oscillatory motion repeats back and forth around mean equilibrium position.',
  'Uniform speed covers equal distances in equal successive time intervals.',
  'Non-uniform velocity involves changing speed or changing direction of motion.',
  'Average speed equals total distance travelled divided by total time taken.',
  'Displacement represents shortest straight line vector between initial final positions.',
  'Odometer records cumulative distance travelled by automobile road vehicles.',
  'Speedometer indicates instantaneous vehicle velocity in kilometres per hour.',
  'Scalar quantities possess magnitude only without spatial directional specification.',
  'Vector quantities require both numerical magnitude and spatial direction.',
  'Relative density compares substance density against pure water density.',
  'Hydrometer floats vertically to measure liquid specific gravity directly.',
  'Lactometer tests milk purity by measuring aqueous milk density.',
  'Archimedes principle states buoyant upthrust equals displaced fluid weight.',
  'Barometer measures atmospheric air pressure using mercury column height.',
  'Manometer measures enclosed gas pressure difference relative to atmosphere.',
  'Pascal law states enclosed fluid pressure transmits equally throughout.',
  'Surface tension causes liquid droplets to minimize exposed surface area.',
  'Capillary rise lifts groundwater upward through narrow soil pores.',
  'Viscosity measures internal fluid resistance against adjacent layer shear.',
  'Streamlined body shape reduces aerodynamic drag during rapid motion.',
  'Friction opposes relative sliding motion between contacting solid surfaces.',
  'Rolling friction remains smaller than sliding friction on smooth tracks.',
  'Lubricants form thin fluid films separating moving metallic machine parts.',
  'Ball bearings convert sliding contact into low-resistance rolling contact.',
  'Moment of force equals applied force multiplied by perpendicular lever arm.',
  'Centre of gravity marks point where total body weight acts.',
  'Stable equilibrium restores tilted body back toward upright base.',
  'Unstable equilibrium topples body further away after slight displacement.',
  'Neutral equilibrium leaves body height unchanged during horizontal rolling.',
  'Kinetic energy depends on body mass and squared speed.',
  'Potential energy depends on object height above reference datum.',
  'Conservation of energy states total mechanical energy remains constant.',
  'Power measures rate of mechanical work performed per unit time.',
  'Watt equals one joule of work completed every second.',
  'Kilowatt hour measures domestic electrical energy consumption billing.',
  'Concave mirror converges parallel incident light rays toward focal point.',
  'Convex mirror diverges incident rays producing wide rear-view field.',
  'Refraction bends light rays across transparent media boundary interfaces.',
  'Snell law relates sine ratio of incidence and refraction angles.',
  'Total internal reflection traps optical signals inside glass fibre cables.',
  'Dispersion splits white sunlight into seven constituent rainbow colours.',
  'Convex lens forms magnified upright image inside simple magnifying glass.',
  'Concave lens corrects short-sightedness myopia by diverging incoming light.',
  'Sound waves require elastic material medium for longitudinal propagation.',
  'Ultrasonic frequencies exceed upper audible human hearing threshold.',
  'Infrasonic vibrations occur below lowest audible human frequency range.',
  'Echo arises when sound reflects off distant rigid walls.',
  'Sonar uses reflected ultrasonic pulses to map ocean floor depth.',
  'Decibel scale quantifies acoustic loudness intensity logarithmically.',
  'Thermal conduction transfers heat energy through vibrating solid lattice.',
  'Convection circulates heated fluid currents upward due to buoyancy.',
  'Radiation transmits infrared thermal energy across empty vacuum space.',
  'Specific heat capacity measures heat needed per kilogram kelvin.',
  'Latent heat drives phase melting without raising substance temperature.',
  'Sublimation converts solid camphor directly into gaseous vapour.',
  'Electrostatic induction charges isolated conductors without physical contact.',
  'Coulomb law governs electrostatic attraction between separated electric charges.',
  'Ohm law relates conductor voltage proportionally to electric current.',
  'Series circuit carries identical electric current through every resistor.',
  'Parallel circuit maintains equal voltage across each branch path.',
  'Fuse wire melts rapidly protecting household wiring from overcurrent.',
  'Earthing diverts leakage fault current safely into ground soil.',
  'Electromagnet strengthens magnetic field using soft iron core.',
  'Galvanometer detects tiny electric currents inside bridge circuits.',
  'Ammeter connects in series with negligible internal resistance.',
  'Voltmeter connects in parallel with very high internal resistance.',
  'Transformer steps alternating voltage up or down via mutual induction.',
  'Magnetic compass needle aligns along Earth geographic north-south meridian.',
  'Diamagnetic materials experience weak repulsion near strong magnetic poles.',
  'Ferromagnetic iron retains strong magnetization inside permanent bar magnets.',
  'Nuclear fission splits heavy uranium nuclei releasing thermal energy.',
  'Nuclear fusion combines light hydrogen nuclei inside solar core.',
  'Radioactive half-life measures time required for half nuclei decay.',
  'Geiger counter detects ionizing radiation pulses inside physics labs.',
  'Semiconductor silicon conducts better when doped with trace impurities.',
  'Diode permits electric current flow along single forward bias direction.',
  'Photovoltaic solar cell converts incident sunlight directly into electricity.',
  'Kepler third law relates planetary orbital period squared to distance.',
  'Escape velocity enables rockets to overcome Earth gravitational attraction.',
  'Geostationary satellite orbits equator matching Earth daily rotation period.',
  'Polar satellite scans entire Earth surface across north-south poles.',
  'Chandrasekhar limit defines maximum stable white dwarf star mass.',
  'Redshift observation confirms continuous expansion of distant galaxies.',
  'Spectrometer analyzes emission lines identifying chemical elements in stars.',
  'Vernier zero error requires algebraic subtraction from observed main reading.',
  'Screw gauge pitch equals linear distance advanced per full rotation.',
  'Least count defines smallest measurement interval resolvable by instrument.',
  'Significant figures express numerical precision of experimental lab readings.',
  'Dimensional analysis checks physical equation homogeneity across SI units.',
  'Random errors fluctuate unpredictably across repeated laboratory measurement trials.',
  'Systematic errors shift all readings consistently in one direction.',
  'Absolute error equals difference between measured value and true value.',
  'Percentage error expresses relative uncertainty per hundred units measured.',
  'Calibration aligns instrument scale against certified national physical standards.',
];

const FULL_TESTBOOK_WITH_UNITS = `${SAMPLE_TEXTBOOK_CONTENT}\n[PDF Page 10]\n${EXTRA_TEXTBOOK_LINES.join('\n')}`;

const QUESTION_TEMPLATES = [
  (subj: string, page: number) => `Regarding ${subj} (p.${page}), which description holds?`,
  (subj: string, page: number) => `What property defines ${subj} on page ${page}?`,
  (subj: string, page: number) => `Identify the physical principle of ${subj} (page ${page}).`,
  (subj: string, page: number) => `How is ${subj} characterized in the p.${page} lesson?`,
  (subj: string, page: number) => `Select the accurate statement about ${subj} (p.${page}):`,
  (subj: string, page: number) => `Which mechanism governs ${subj} per page ${page}?`,
  (subj: string, page: number) => `Evaluate ${subj} based on the page ${page} text:`,
  (subj: string, page: number) => `Which measurement rule applies to ${subj} on p.${page}?`,
  (subj: string, page: number) => `State the verified behaviour of ${subj} (page ${page}).`,
  (subj: string, page: number) => `What distinguishes ${subj} in the page ${page} notes?`,
];

function buildMockNemotronMcqs(count: number, seedOffset: number, duplicateFirst = false) {
  const letters = ['A', 'B', 'C', 'D'] as const;
  const items: any[] = [];
  for (let i = 0; i < count; i++) {
    const idx = seedOffset + i;
    const line = EXTRA_TEXTBOOK_LINES[idx % EXTRA_TEXTBOOK_LINES.length];
    const words = line.replace(/\.$/, '').split(' ');
    const subj = words.slice(0, 3).join(' ');
    const rest = words.slice(3).join(' ');
    const page = 10;
    const correctLetter = letters[idx % 4];
    const opts: Record<'A' | 'B' | 'C' | 'D', string> = {
      A: `Unrelated mechanical assumption alpha ${idx}`,
      B: `Arbitrary thermal hypothesis beta ${idx}`,
      C: `Incorrect optical claim gamma ${idx}`,
      D: `Non-standard acoustic conjecture delta ${idx}`,
    };
    opts[correctLetter] = rest;

    const qText =
      duplicateFirst && i === 0
        ? `Regarding Prefix kilo represents (p.10), which description holds?`
        : QUESTION_TEMPLATES[idx % QUESTION_TEMPLATES.length](subj, page);

    items.push({
      question: qText,
      options: opts,
      correctAnswer: correctLetter,
      explanation: `Page ${page} textbook verification: ${line} (Concept: ${subj}).`,
      difficulty: i % 5 === 0 ? 'MODERATE' : i % 3 === 0 ? 'EXPERT' : 'ADVANCED',
      questionType: 'Conceptual Understanding',
      importanceClassification: 'VERY HIGH IMPORTANCE',
      topic: subj,
      sourceReference: `Class 6 Science Term 1 (Std 6 • General Studies • Unit 1 • Measurements and SI Units)`,
      sourcePage: page,
      bookBackReference: i % 10 === 0 ? `Measurements and SI Units • PDF Page 9 • Book-Back #1` : null,
    });
  }
  return items;
}

async function withMockNemotronServer(
  handler: (requestedCount: number, callNumber: number) => { status?: number; questions?: any[]; truncated?: boolean },
  fn: () => Promise<void>
) {
  let callNum = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      callNum++;
      let parsedBody: any = {};
      try { parsedBody = JSON.parse(body); } catch {}
      const prompt = String(parsedBody?.messages?.[1]?.content || '');
      const countMatch = prompt.match(/generate EXACTLY (\d+)/i);
      const reqCnt = countMatch ? Number(countMatch[1]) : 10;

      const out = handler(reqCnt, callNum);
      if (out.status && out.status >= 400) {
        res.writeHead(out.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `Simulated HTTP ${out.status}` } }));
        return;
      }

      const content = out.truncated
        ? '{"questions": [{"question": "Incomplete'
        : JSON.stringify({ questions: out.questions || [] });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: `mock_nem_${callNum}`,
        model: 'nvidia/nemotron-3-ultra-550b-a55b',
        choices: [{
          index: 0,
          message: { role: 'assistant', content },
          finish_reason: out.truncated ? 'length' : 'stop',
        }],
        usage: { prompt_tokens: 450, completion_tokens: 650, total_tokens: 1100 },
      }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as any;

  const prevBase = process.env.NVIDIA_BASE_URL;
  const prevKey = process.env.NVIDIA_API_KEY;
  process.env.NVIDIA_BASE_URL = `http://127.0.0.1:${addr.port}/v1`;
  process.env.NVIDIA_API_KEY = process.env.NVIDIA_API_KEY || 'nvapi-test-ultimate-skill-key-123456';
  resetBreakerForTests('nemotron_api');

  try {
    await fn();
  } finally {
    server.close();
    if (prevBase !== undefined) process.env.NVIDIA_BASE_URL = prevBase;
    else delete process.env.NVIDIA_BASE_URL;
    if (prevKey !== undefined) process.env.NVIDIA_API_KEY = prevKey;
    else delete process.env.NVIDIA_API_KEY;
    resetBreakerForTests('nemotron_api');
  }
}

async function main() {
  console.log('\n=== TNPSC_ULTIMATE_TEXTBOOK_INTELLIGENCE_MCQ_SKILL ACCEPTANCE SUITE ===\n');

  // 1. Permanent Skill Registration & 20/50/30 Difficulty Check
  await AISkillRegistryService.syncCanonicalSkills();
  const skill = await AISkillRegistryService.getSkillById(ULTIMATE_TEXTBOOK_SKILL_ID);
  assert.ok(skill, 'TNPSC_ULTIMATE_TEXTBOOK_INTELLIGENCE_MCQ_SKILL must be registered in ai_skills_registry');
  assert.equal(skill.primaryProvider, 'nemotron');
  assert.deepEqual(skill.difficultyDistribution, { EASY: 20, MEDIUM: 50, HARD: 30 });
  assert.equal(skill.statusIndicators.skillInstalled, true);
  console.log('✅ PASS [1]: Permanent registration & 20/50/30 distribution verified');

  // 2. Book-Back + In-Text + Table/Example Textbook Reading Check
  const bb = extractBookBackQuestions({
    textbookContent: SAMPLE_TEXTBOOK_CONTENT,
    sourcePages: [5, 6, 7, 8, 9],
    lessonTitle: 'Measurements and SI Units',
  });
  assert.ok(bb.questions.length >= 3, 'Expected >= 3 extracted book-back/in-text exercise items');
  assert.ok(bb.bookBackPages.includes(9));

  const intel = await analyzeLessonIntelligence({
    textbookContent: SAMPLE_TEXTBOOK_CONTENT,
    sourcePages: [5, 6, 7, 8, 9],
    subject: 'General Studies',
    standard: 6,
    unitTitle: 'General Science',
    lessonTitle: 'Measurements and SI Units',
    examGroup: 'group4',
  });
  assert.ok(intel.importantConcepts.length >= 4);
  assert.ok(intel.tablesDetectedCount >= 1);
  console.log(`✅ PASS [2]: Textbook intelligence extracted ${intel.importantConcepts.length} concepts, ${bb.questions.length} exercise items, ${intel.tablesDetectedCount} tables`);

  // 3. Input Validation (0 rejected, 101 rejected)
  for (const invalidCount of [0, -5, 101, 150]) {
    await assert.rejects(
      () =>
        tnpscEliteMcqSkillService.generateEliteMcqs({
          provider: 'nemotron',
          examGroup: 'group4',
          subject: 'General Studies',
          standard: 6,
          unitId: 1,
          unitTitle: 'General Science',
          lessonTitle: 'Measurements and SI Units',
          questionCount: invalidCount,
          difficultyDistribution: { EASY: 20, MEDIUM: 50, HARD: 30 },
          questionTypes: ['Conceptual Understanding'],
          language: 'english',
          textbookContent: FULL_TESTBOOK_WITH_UNITS,
          sourcePages: [5, 6, 7, 8, 9, 10],
        }),
      /between 1 and 100/i,
      `Expected count ${invalidCount} to be rejected`
    );
  }
  console.log('✅ PASS [3]: Strict 1..100 input validation verified (0 & 101 rejected)');

  // 4. Acceptance Tests for 25, 50, 80, and 100 exact counts + duplicate/answer-leak replacement + timeout recovery
  for (const targetCount of [25, 50, 80, 100]) {
    let seed = 0;
    await withMockNemotronServer(
      (reqCnt, callNum) => {
        // Inject one transient 503 timeout/overload on call 2 for target 25, and one duplicate on call 2 for target 50
        if (targetCount === 25 && callNum === 2) {
          return { status: 503 };
        }
        const batch = buildMockNemotronMcqs(reqCnt, seed, targetCount === 50 && callNum === 2);
        seed += reqCnt;
        return { questions: batch };
      },
      async () => {
        const res = await tnpscEliteMcqSkillService.generateEliteMcqs({
          provider: 'nemotron',
          examGroup: 'group4',
          subject: 'General Studies',
          standard: 6,
          unitId: 1,
          unitTitle: 'General Science',
          lessonTitle: 'Measurements and SI Units',
          questionCount: targetCount,
          subBatchSize: 10,
          difficultyDistribution: { EASY: 20, MEDIUM: 50, HARD: 30 },
          questionTypes: ['Conceptual Understanding', 'Analytical', 'Statement-based'],
          language: 'english',
          textbookContent: FULL_TESTBOOK_WITH_UNITS,
          sourcePages: [5, 6, 7, 8, 9, 10],
          minQualityScore: 85,
          strictDuplicateCheck: true,
          enableReverseQuestionDetection: true,
          autoStage: false,
        });

        if (res.acceptedCount !== targetCount) {
          console.error('Rejection sample:', JSON.stringify(res.rejectionDiagnostics?.slice(0, 8), null, 2));
        }
        assert.equal(res.acceptedCount, targetCount, `Expected exact ${targetCount}/${targetCount} accepted MCQs`);
        assert.equal(res.completedTarget, true);
        assert.equal(res.generationStatus, 'COMPLETED');
        assert.equal(res.remainingCount, 0);
        assert.ok(res.questions.every((q) => (q.qualityScore || 0) >= 85), 'Every question must score >= 85');
        assert.ok(res.questions.every((q) => Boolean(q.explanation && q.explanation.length > 40)));
        assert.ok(res.questions.every((q) => ['A', 'B', 'C', 'D'].includes(q.correctAnswer)));

        // Verify zero duplicate questions in accepted output
        const uniqueStems = new Set(res.questions.map((q) => q.normalizedQuestionHash));
        assert.equal(uniqueStems.size, targetCount, 'Expected zero duplicate normalized stems');
        console.log(`✅ PASS [EXACT ${targetCount}]: accepted=${res.acceptedCount}/${res.requestedCount}, batches=${res.providerTelemetry.batchCount}, avgScore=${res.qualityReport.averageScore}, status=${res.generationStatus}`);
      }
    );
  }

  // 5. Restart recovery check for orphaned running jobs
  const recovered = await tnpscEliteMcqSkillService.recoverInterruptedJobs();
  assert.ok(Number.isInteger(recovered) && recovered >= 0);
  console.log(`✅ PASS [5]: recoverInterruptedJobs() verified (recovered=${recovered})`);

  // 6. Live NVIDIA Nemotron 3 Ultra real API verification (if NVIDIA_API_KEY configured)
  if (process.env.NVIDIA_API_KEY && !process.env.NVIDIA_API_KEY.startsWith('nvapi-test')) {
    const liveRes = await tnpscEliteMcqSkillService.generateEliteMcqs({
      provider: 'nemotron',
      examGroup: 'group4',
      subject: 'General Studies',
      standard: 6,
      unitId: 1,
      unitTitle: 'General Science',
      lessonTitle: 'Measurements and SI Units',
      questionCount: 5,
      subBatchSize: 5,
      difficultyDistribution: { EASY: 20, MEDIUM: 50, HARD: 30 },
      questionTypes: ['Conceptual Understanding', 'Analytical', 'Statement-based'],
      language: 'english',
      textbookContent: SAMPLE_TEXTBOOK_CONTENT,
      sourcePages: [5, 6, 7, 8, 9],
      minQualityScore: 85,
      autoStage: false,
    });
    assert.equal(liveRes.acceptedCount, 5, `Expected 5/5 live Nemotron MCQs, got ${liveRes.acceptedCount}`);
    assert.equal(liveRes.provider, 'nemotron');
    assert.equal(liveRes.generationStatus, 'COMPLETED');
    console.log(`✅ PASS [6 LIVE NEMOTRON]: 5/5 live MCQs via ${liveRes.model}, avgScore=${liveRes.qualityReport.averageScore}, time=${liveRes.generationTimeMs}ms`);
  }

  console.log('\n🎉 ALL TNPSC_ULTIMATE_TEXTBOOK_INTELLIGENCE_MCQ_SKILL ACCEPTANCE TESTS PASSED!\n');
}

main()
  .catch((err) => {
    console.error('ULTIMATE SKILL ACCEPTANCE TEST FAILED:', err);
    process.exit(1);
  })
  .finally(async () => {
    await pool.end().catch(() => {});
  });
