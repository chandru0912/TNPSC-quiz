import pool from '../db';
import {
  copyPreviousCurrentAffairsDay,
  ensureCurrentAffairsSchema,
  importCurrentAffairsItems,
} from '../services/currentAffairsService';

const SAMPLE_DEC_26_ITEMS = [
  {
    topicKey: 'tamil-nadu-government-schemes',
    headline: 'TN announces blue uniforms and free sportswear for school students',
    note: 'Scheme Overview: Tamil Nadu School Education Department rolled out updated uniforms and free sportswear for government school students.\nPrelims Strategy Tip: Link Tamil Nadu school welfare schemes with social justice and human capital indicators.',
    questionText: 'Which Tamil Nadu department administers the free school uniform and sportswear initiative for government school students?',
    options: [
      'School Education Department',
      'Rural Development Department',
      'Industries Department',
      'Tourism and Culture Department',
    ],
    correctAnswer: 0,
    explanation: 'The Tamil Nadu School Education Department implements the free uniform and sportswear programme for government school students.',
    sourceName: 'Government of Tamil Nadu',
    sourceUrl: 'https://www.tn.gov.in/',
    eventDate: '2026-12-25',
    difficulty: 'Easy' as const,
  },
  {
    topicKey: 'indian-polity-governance',
    headline: 'Sixth National Conference of Chief Secretaries held in New Delhi',
    note: 'Cooperative Federalism: The conference reviews state-centre governance reforms, service delivery and digital public infrastructure.\nPrelims Strategy Tip: Focus on cooperative federalism bodies and NITI Aayog governance frameworks.',
    questionText: 'What is the primary constitutional theme reinforced by annual National Conferences of Chief Secretaries?',
    options: [
      'Cooperative federalism and administrative coordination',
      'Emergency financial proclamation',
      'Judicial appointment review',
      'Delimitation of Lok Sabha seats',
    ],
    correctAnswer: 0,
    explanation: 'The National Conference of Chief Secretaries strengthens cooperative federalism by aligning Union and State administrative priorities.',
    sourceName: 'PIB India',
    sourceUrl: 'https://pib.gov.in/',
    eventDate: '2026-12-26',
    difficulty: 'Medium' as const,
  },
];

const SAMPLE_DEC_27_ITEMS = [
  {
    topicKey: 'tamil-nadu-government-schemes',
    headline: 'Tamil Nadu expands Morning Breakfast Scheme monitoring across primary schools',
    note: 'Nutrition & Attendance: Daily attendance and nutrition tracking under the Chief Minister’s Breakfast Scheme were reviewed across Tamil Nadu districts.\nTarget Beneficiaries: Government and aided primary school students (Classes 1–5).\nPrelims Strategy Tip: Remember Tamil Nadu pioneers mid-day meal and breakfast nutrition programmes for foundational learning.',
    questionText: 'The Chief Minister’s Morning Breakfast Scheme in Tamil Nadu primarily targets students in which school stage?',
    options: [
      'Primary school students in Classes 1 to 5',
      'Higher secondary students in Classes 11 and 12',
      'Polytechnic diploma trainees',
      'Postgraduate university scholars',
    ],
    correctAnswer: 0,
    explanation: 'Tamil Nadu’s Morning Breakfast Scheme covers primary school students (Classes 1 to 5) to curb classroom hunger and improve attendance.',
    sourceName: 'Government of Tamil Nadu',
    sourceUrl: 'https://www.tn.gov.in/',
    eventDate: '2026-12-27',
    difficulty: 'Easy' as const,
  },
  {
    topicKey: 'tamil-nadu-culture-heritage',
    headline: 'Sangam-era brick structures documented in Tamil Nadu archaeological conservation drive',
    note: 'Heritage Preservation: State Archaeology Department teams catalogued Sangam-age brick walls, potsherds and Tamil-Brahmi inscriptions for conservation.\nSignificance: Reinforces urban settlement continuity in the Vaigai and Porunai river basins.\nPrelims Strategy Tip: Pair Vaigai basin (Keeladi) with Porunai river civilization sites (Sivakalai, Adichanallur).',
    questionText: 'Which script is commonly found inscribed on Sangam-era pottery shards unearthed at Keeladi and Porunai sites?',
    options: [
      'Tamizhi (Tamil-Brahmi)',
      'Kharosthi',
      'Devanagari',
      'Modi',
    ],
    correctAnswer: 0,
    explanation: 'Excavations at Keeladi and Porunai valley sites unearthed pottery bearing Tamizhi (Tamil-Brahmi) graffiti and inscriptions.',
    sourceName: 'Tamil Nadu Department of Archaeology',
    sourceUrl: 'https://www.tnarch.gov.in/',
    eventDate: '2026-12-27',
    difficulty: 'Medium' as const,
  },
  {
    topicKey: 'indian-polity-governance',
    headline: 'Parliamentary committees review digital grievance redressal timelines under Citizen Charters',
    note: 'Good Governance: Ministries were asked to publish measurable disposal SLAs on CPGRAMS portals.\nConstitutional Context: Citizen Charters promote transparency and administrative accountability.\nPrelims Strategy Tip: Distinguish statutory Lokpal mechanisms from executive Citizen Charter benchmarks.',
    questionText: 'Which national portal is used by the Central Government for centralized public grievance redressal and monitoring?',
    options: [
      'CPGRAMS',
      'UMANG Pay',
      'e-Shram',
      'BHASHINI',
    ],
    correctAnswer: 0,
    explanation: 'CPGRAMS (Centralized Public Grievance Redressal and Monitoring System) handles citizen grievances across central and state departments.',
    sourceName: 'DARPG India',
    sourceUrl: 'https://pgportal.gov.in/',
    eventDate: '2026-12-27',
    difficulty: 'Easy' as const,
  },
  {
    topicKey: 'indian-economy-budget',
    headline: 'RBI highlights digital payments resilience and UPI merchant adoption trends',
    note: 'Financial Inclusion: UPI transaction volumes continued steady growth across Tier-2 and Tier-3 towns during December 2026.\nInstitutional Role: NPCI operates UPI under Reserve Bank of India oversight.\nPrelims Strategy Tip: Know the difference between RBI’s Payments Vision milestones and NPCI’s retail settlement rails.',
    questionText: 'Which institution developed and operates the Unified Payments Interface (UPI) retail payment rail in India?',
    options: [
      'National Payments Corporation of India (NPCI)',
      'Securities and Exchange Board of India (SEBI)',
      'SIDBI',
      'Export-Import Bank of India',
    ],
    correctAnswer: 0,
    explanation: 'NPCI (National Payments Corporation of India) developed and operates UPI under RBI supervision.',
    sourceName: 'Reserve Bank of India',
    sourceUrl: 'https://www.rbi.org.in/',
    eventDate: '2026-12-27',
    difficulty: 'Easy' as const,
  },
  {
    topicKey: 'science-technology-space',
    headline: 'ISRO completes ground qualification checks for next-generation cryo propulsion stage',
    note: 'Space Propulsion: Cryogenic stage tests validate liquid oxygen and liquid hydrogen engine restart reliability for heavy-lift missions.\nPrelims Strategy Tip: Cryogenic engines burn liquid hydrogen as fuel and liquid oxygen as oxidiser.',
    questionText: 'What propellant combination is used in ISRO’s cryogenic upper stages?',
    options: [
      'Liquid Hydrogen (fuel) and Liquid Oxygen (oxidiser)',
      'Solid HTPB and Ammonium Perchlorate',
      'Kerosene and Nitric Acid only',
      'Methane and Xenon gas',
    ],
    correctAnswer: 0,
    explanation: 'Cryogenic rocket stages use Liquid Hydrogen (LH2) as fuel and Liquid Oxygen (LOX) as oxidiser at ultra-low temperatures.',
    sourceName: 'ISRO',
    sourceUrl: 'https://www.isro.gov.in/',
    eventDate: '2026-12-27',
    difficulty: 'Medium' as const,
  },
  {
    topicKey: 'environment-geography-climate',
    headline: 'Coastal mangrove restoration drive expands greenbelt along Tamil Nadu estuaries',
    note: 'Coastal Resilience: Mangrove plantations along Cauvery delta and Pulicat belts act as natural bio-shields against cyclonic storm surges.\nPrelims Strategy Tip: Pichavaram and Muthupet are major mangrove ecosystems in Tamil Nadu.',
    questionText: 'Which pair correctly identifies major mangrove wetland ecosystems located in Tamil Nadu?',
    options: [
      'Pichavaram and Muthupet',
      'Bhitarkanika and Sundarbans',
      'Vembanad and Ashtamudi',
      'Chilika and Kolleru',
    ],
    correctAnswer: 0,
    explanation: 'Pichavaram (Cuddalore) and Muthupet (Tiruvarur/Nagapattinam) are prominent mangrove forests in Tamil Nadu.',
    sourceName: 'ENVIS Tamil Nadu',
    sourceUrl: 'https://www.environment.tn.gov.in/',
    eventDate: '2026-12-27',
    difficulty: 'Easy' as const,
  },
];

async function run() {
  await ensureCurrentAffairsSchema();

  await importCurrentAffairsItems(
    '2026-12-26',
    SAMPLE_DEC_26_ITEMS,
    {
      publish: true,
      title: '26 December 2026 Current Affairs',
      summary: 'Covers 25 December 2026 TNPSC Current Affairs updates.',
    },
    'system-seed'
  );

  await importCurrentAffairsItems(
    '2026-12-27',
    SAMPLE_DEC_27_ITEMS,
    {
      publish: true,
      title: '27 December 2026 Current Affairs',
      summary: '27 December 2026 verified TN & National Current Affairs updates (source set for 28 Dec edition).',
    },
    'system-seed'
  );

  const copied = await copyPreviousCurrentAffairsDay(
    '2026-12-28',
    {
      sourceDate: '2026-12-27',
      publish: true,
      title: '28 December 2026 Current Affairs',
      summary: 'Morning 6:00 AM IST Edition · Covers 27 December 2026 (Before 1 Day) Current Affairs updates.',
    },
    'system-seed'
  );

  console.log(
    JSON.stringify({
      seeded: true,
      editionDate: copied.targetDate,
      sourceDate: copied.sourceDate,
      totalItems: copied.total,
      status: copied.day?.status,
    })
  );
  await pool.end();
}

run().catch((err) => {
  console.error('Seed error:', err);
  process.exit(1);
});
