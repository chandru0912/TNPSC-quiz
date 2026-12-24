import assert from 'node:assert/strict';
import http from 'node:http';
import pool from '../db';
import { AIProviderFactory } from '../services/ai/ai-provider.factory';
import { AIProviderConfigService } from '../services/ai/ai-provider-config.service';
import { AIPromptsService } from '../services/ai/ai-prompts.service';
import { GeminiProviderService } from '../services/ai/providers/gemini/gemini.service';
import {
  NEMOTRON_DEFAULT_BASE_URL,
  NEMOTRON_DEFAULT_MODEL,
  maskNvidiaApiKey,
  validateNvidiaBaseUrl,
} from '../services/ai/providers/nemotron/nemotron.config';
import {
  NemotronHttpError,
  NemotronService,
  parseNemotronJsonResponse,
} from '../services/ai/providers/nemotron/nemotron.service';
import { generateMcqs } from '../services/mcqGenerator';
import { aiWorkflowOrchestratorService } from '../services/aiWorkflowOrchestratorService';
import { resetBreakerForTests } from '../services/circuitBreakerService';

const SAMPLE_SCIENCE_PASSAGE = `
[PDF Page 1]
Unit 1: Comprehensive General Science Revision (Samacheer Kalvi Class 6-8)
Measurement: The SI unit of length is metre distance scale. Kilogram measures total matter mass inside solids. Atomic clock oscillations regulate international time standard second intervals. Kelvin scale starts at absolute zero temperature without negative values. Electric circuit current uses ampere unit meter. Luminous candela rates bulb brightness output. Mole counts elementary chemical particles.
Mechanics & Motion: An odometer records vehicle travel distance. A speedometer shows instantaneous highway velocity. Circular motion rotates objects around fixed center axis paths. Periodic oscillatory pendulum motion repeats after equal intervals. Friction opposes sliding motion between rough contact surfaces. Gravitational attraction pulls apples vertically toward Earth center.
Light & Optics: Rectilinear propagation causes straight light ray shadows. Plane mirror surfaces form virtual erect lateral inverted images. Concave parabolic mirrors focus sunlight into hot solar cookers. Convex rearview mirrors widen traffic highway field vision. White prism sunlight dispersion splits into seven rainbow spectrum colors.

[PDF Page 2]
Heat & Electricity: Clinical mercury thermometers measure human fever temperature. Brass bimetallic strips bend upon uneven thermal expansion. Silver metallic copper conductors carry electric charges freely. Dry vulcanized rubber insulators block shock leakage hazards. Voltaic dry cells convert stored chemical energy into electricity. Tungsten filament coils glow brightly inside incandescent bulbs. Solenoid iron electromagnets lift heavy scrapyard steel loads.
Magnetism & Matter: Lodestone magnetite rocks act as natural magnetic ores. Opposite north south magnetic poles attract each other strongly. Sublimation changes solid camphor directly into aromatic camphor vapor. Evaporation cools earthen clay pot drinking water naturally. Distillation separates pure freshwater from salty seawater mixtures. Chromatography separates colored ink pigments on filter paper strips.
Biology & Chemistry: Chloroplast chlorophyll pigments trap sunlight inside plant leaves. Stomata leaf pores exchange carbon dioxide during photosynthesis reactions. Mitochondria organelles generate cellular ATP energy currency molecules. Hemoglobin iron pigment transports oxygen inside red blood cells. Platelets trigger blood clotting to seal skin wounds rapidly. Hydrochloric stomach acid digests dietary proteins safely. Sodium bicarbonate baking soda neutralizes acidic bee sting venom. Nitrogen atmospheric gas makes up seventy eight percent air volume. Ozone stratospheric layers shield crops from ultraviolet radiation rays.
Earth & Space: Crustal tectonic plate movement triggers seismic earthquake waves. Anemometer rotating cups measure atmospheric wind speed velocity. Rain gauge funnels collect daily monsoon precipitation depth. Silicon quartz sand crystals power solar photovoltaic panels. Biogas anaerobic digesters produce clean methane cooking fuel. Reforestation tree belts prevent fertile topsoil erosion losses. Mercury closest inner planet orbits Sun fastest without moons. Saturn rings contain icy orbiting rock fragments. Halley periodic comet returns near Earth every seventy six years. Tidal ocean bulges rise under lunar gravitational pull.
Energy & Health: Kinetic moving waterfall turbine blades spin hydroelectric generators. Geothermal underground steam wells heat turbine power stations. Vitamin ascorbic citrus fruits prevent bleeding scurvy gums. Calcium mineral dairy foods strengthen growing skeletal bones. Iodine iodized table salt prevents thyroid goitre swelling. Pasteurization mild heating kills harmful milk bacteria safely. Vaccination weak antigens build lasting adaptive immune memory. Drip irrigation pipes deliver water drops directly near plant roots. Compost earthworm vermicompost enriches organic garden soil nutrients. Acoustics sound pitch rises with higher vibration frequency hertz. Ultrahigh sonar sound waves map deep ocean floor trenches.
`.trim();

function buildEnglishMcqPool(count: number, offset = 0): any[] {
  const specs: Array<{ q: string; a: string; b: string; c: string; d: string; topic: string }> = [
    { q: 'Which SI quantity uses metre to measure distance between endpoints?', a: 'Length standard distance scale', b: 'Electrical bulb voltage drop', c: 'Milk bacterial acidity index', d: 'Solar panel silicon thickness', topic: 'Length' },
    { q: 'What does kilogram quantify in standard physical solids?', a: 'Total matter mass inside solids', b: 'Rainbow spectrum band angle', c: 'Highway tyre rotation friction', d: 'Ocean trench depth pressure', topic: 'Mass' },
    { q: 'Which instrument regulates international standard second time intervals?', a: 'Atomic clock oscillations', b: 'Dry rubber glove insulator', c: 'Earthen clay drinking pot', d: 'Vermicompost earthworm bin', topic: 'Timekeeping' },
    { q: 'Why does the kelvin thermodynamic scale avoid negative readings?', a: 'Kelvin scale starts at absolute zero temperature', b: 'Kelvin melts solid camphor directly', c: 'Kelvin widens traffic convex mirrors', d: 'Kelvin separates black ink dyes', topic: 'Kelvin' },
    { q: 'Which meter unit measures steady flow in electric circuits?', a: 'Electric circuit current uses ampere unit', b: 'Stratospheric ozone ultraviolet shield', c: 'Hydrochloric acid protein digestion', d: 'Seismic crustal wave tremor', topic: 'Current' },
    { q: 'What quantity does the candela standard rate in lighting?', a: 'Luminous candela rates bulb brightness output', b: 'Anaerobic digester methane gas yield', c: 'Blood platelet clot sealing rate', d: 'Iodized salt thyroid nutrition level', topic: 'Candela' },
    { q: 'In quantitative chemistry, what does the mole unit count?', a: 'Elementary chemical particles', b: 'Orbital planetary moon craters', c: 'Rearview mirror blind zones', d: 'Pendulum clock brass weights', topic: 'Mole' },
    { q: 'Which automobile dial tracks cumulative journey distance travelled?', a: 'Odometer records vehicle travel distance', b: 'Anemometer spins in mountain winds', c: 'Sonogram maps deep sea valleys', d: 'Pipette drops stomach enzymes', topic: 'Odometer' },
    { q: 'What does a dashboard speedometer display to the driver?', a: 'Instantaneous highway velocity', b: 'Pure freshwater seawater salt', c: 'Chlorophyll glucose sugar yield', d: 'Tungsten lamp glowing heat', topic: 'Speedometer' },
    { q: 'How does periodic oscillatory pendulum motion behave in timekeeping?', a: 'Repeats after equal intervals', b: 'Splits sunlight into violet bands', c: 'Stops bleeding inside skin cuts', d: 'Neutralizes acidic wasp venom', topic: 'Oscillation' },
    { q: 'Which mechanical force resists objects sliding across rough floors?', a: 'Friction opposes sliding motion between rough contact surfaces', b: 'Sublimation turns ice cubes into methane', c: 'Magnetite draws red blood hemoglobin', d: 'Drip pipe wets citrus leaves', topic: 'Friction' },
    { q: 'Why do ripe apples fall straight downward from branches?', a: 'Gravitational attraction pulls apples vertically toward Earth center', b: 'Bimetallic brass bends toward sunlight rays', c: 'Nitrogen gas dissolves bone calcium', d: 'Camphor vapor freezes seawater droplets', topic: 'Gravity' },
    { q: 'What geometric light property produces crisp opaque shadow outlines?', a: 'Rectilinear propagation causes straight light ray shadows', b: 'Evaporation cools solar photovoltaic crystals', c: 'Pasteurization heats Saturn icy fragments', d: 'Reforestation spins wind turbine blades', topic: 'Optics' },
    { q: 'Describe the optical image formed inside flat plane mirrors.', a: 'Plane mirror surfaces form virtual erect lateral inverted images', b: 'Concave mirrors store volcanic steam pressure', c: 'Chromatography splits milk calcium minerals', d: 'Sonar waves trigger immune antibodies', topic: 'Plane Mirror' },
    { q: 'Which mirror shape concentrates parallel sunlight into solar cookers?', a: 'Concave parabolic mirrors focus sunlight into hot solar cookers', b: 'Convex plane lenses trap ocean currents', c: 'Silver copper bars block electric shocks', d: 'Quartz watches boil salty seawater', topic: 'Concave Mirror' },
    { q: 'Why are convex mirrors fitted beside car doors on highways?', a: 'Convex rearview mirrors widen traffic highway field vision', b: 'Convex mirrors convert acid into baking soda', c: 'Convex glass measures daily rain depth', d: 'Convex lenses dissolve hemoglobin iron', topic: 'Convex Mirror' },
    { q: 'What occurs when white sunlight passes through glass prisms?', a: 'White prism sunlight dispersion splits into seven rainbow spectrum colors', b: 'Prisms absorb atmospheric nitrogen volumes', c: 'Prisms turn clay pots into electromagnets', d: 'Prisms ferment methane inside biogas pits', topic: 'Dispersion' },
    { q: 'Which medical thermometer checks elevated human body fever?', a: 'Clinical mercury thermometers measure human fever temperature', b: 'Atomic pendulum gauges check tyre pressure', c: 'Barometer tubes weigh sulfur powder', d: 'Rain funnels sterilize spoiled milk', topic: 'Thermometer' },
    { q: 'Why does a riveted brass iron bimetallic strip curve on heating?', a: 'Brass bimetallic strips bend upon uneven thermal expansion', b: 'Iron strips convert oxygen into glucose', c: 'Brass neutralizes gastric stomach acid', d: 'Iron strips repel north magnetite poles', topic: 'Expansion' },
    { q: 'Which metallic materials allow electric charges to flow effortlessly?', a: 'Silver metallic copper conductors carry electric charges freely', b: 'Vulcanized dry rubber conducts high voltage currents', c: 'Camphor crystals store hydroelectric turbine power', d: 'Filter paper strips generate solar sparks', topic: 'Conductors' },
    { q: 'Why are electricians gloves coated with dry rubber material?', a: 'Dry vulcanized rubber insulators block shock leakage hazards', b: 'Rubber enhances sound vibration frequency', c: 'Rubber accelerates topsoil water runoff', d: 'Rubber freezes pure distilled seawater', topic: 'Insulators' },
    { q: 'How do portable dry cells power flashlights and torches?', a: 'Voltaic dry cells convert stored chemical energy into electricity', b: 'Dry cells trap stratospheric ozone ultraviolet rays', c: 'Dry cells bend plane mirror reflections', d: 'Dry cells spin oceanic tidal bulges', topic: 'Dry Cell' },
    { q: 'Which wire element glows incandescent inside classic light bulbs?', a: 'Tungsten filament coils glow brightly inside incandescent bulbs', b: 'Silicon compost worms warm lamp shades', c: 'Copper odometer gears cool filament heat', d: 'Sodium bicarbonate lights biogas burners', topic: 'Filament' },
    { q: 'How do steel recycling cranes lift heavy metallic scrap bundles?', a: 'Solenoid iron electromagnets lift heavy scrapyard steel loads', b: 'Glass prisms sort nonmagnetic plastic scraps', c: 'Mercury thermometers melt rusty iron', d: 'Bimetallic springs dissolve copper wires', topic: 'Electromagnet' },
    { q: 'Which naturally occurring mineral rock possesses inherent magnetic attraction?', a: 'Lodestone magnetite rocks act as natural magnetic ores', b: 'Bicarbonate camphor crystals pull steel needles', c: 'Quartz raindrops magnetize wind anemometers', d: 'Chlorophyll ores deflect compass pointers', topic: 'Lodestone' },
    { q: 'How do unlike magnetic poles interact when brought close together?', a: 'Opposite north south magnetic poles attract each other strongly', b: 'Opposite poles convert mass into light years', c: 'Unlike poles eliminate gravitational weight pull', d: 'South poles vaporize seawater salt', topic: 'Magnet Poles' },
    { q: 'What phase transition turns solid camphor straight into gas?', a: 'Sublimation changes solid camphor directly into aromatic camphor vapor', b: 'Distillation melts vulcanized rubber gloves', c: 'Pasteurization freezes liquid milk protein', d: 'Drip irrigation evaporates ozone gas', topic: 'Sublimation' },
    { q: 'Why does water stored inside earthen clay pots stay refreshingly cool?', a: 'Evaporation cools earthen clay pot drinking water naturally', b: 'Solenoid coils chill earthenware water tanks', c: 'Tungsten bulbs freeze ceramic pot pores', d: 'Platelets seal microscopic clay vessels', topic: 'Evaporation' },
    { q: 'Which laboratory purification process separates freshwater from salty seawater?', a: 'Distillation separates pure freshwater from salty seawater mixtures', b: 'Sublimation filters red blood platelets', c: 'Vaccination purifies polluted topsoil nutrients', d: 'Dispersive prisms desalinate ocean tides', topic: 'Distillation' },
    { q: 'How can mixed ink pigments be resolved on paper strips?', a: 'Chromatography separates colored ink pigments on filter paper strips', b: 'Electrolysis separates Saturn ice rings', c: 'Anemometry isolates citrus vitamin juice', d: 'Geothermal steam separates copper wire', topic: 'Chromatography' },
    { q: 'Which green cellular organelle captures sunlight inside plant leaves?', a: 'Chloroplast chlorophyll pigments trap sunlight inside plant leaves', b: 'Mitochondria spores block wind velocity', c: 'Platelet cells focus parabolic solar rays', d: 'Iodine crystals tint dry tree bark', topic: 'Chloroplast' },
    { q: 'Which microscopic leaf pores regulate carbon dioxide uptake?', a: 'Stomata leaf pores exchange carbon dioxide during photosynthesis reactions', b: 'Voltaic leaf cells emit electromagnetic waves', c: 'Pendulum stalks stabilize stem height', d: 'Tungsten veins stiffen green petals', topic: 'Stomata' },
    { q: 'Why are mitochondria called the powerhouse inside living eukaryotic cells?', a: 'Mitochondria organelles generate cellular ATP energy currency molecules', b: 'Mitochondria spin earthen clay cooling water', c: 'Mitochondria bend concave highway mirrors', d: 'Mitochondria refract seven rainbow colors', topic: 'Mitochondria' },
    { q: 'Which iron-rich protein binds oxygen inside human red blood cells?', a: 'Hemoglobin iron pigment transports oxygen inside red blood cells', b: 'Ascorbic citrus oil carries nitrogen volumes', c: 'Bicarbonate crystals transport volcanic steam', d: 'Calcium salts pump seawater through veins', topic: 'Hemoglobin' },
    { q: 'What vital blood component halts bleeding across broken skin?', a: 'Platelets trigger blood clotting to seal skin wounds rapidly', b: 'Iodine enzymes dilute honey bee venom', c: 'Solar panels knit epidermal scar tissue', d: 'Hydrochloric acid closes capillary tears', topic: 'Platelets' },
    { q: 'Which corrosive acid helps gastric enzymes break down dietary proteins?', a: 'Hydrochloric stomach acid digests dietary proteins safely', b: 'Citrus nitric juice digests granite bedrock', c: 'Methane gas digests green leaf stomata', d: 'Silicon acid liquefies thyroid minerals', topic: 'Digestion' },
    { q: 'Why is mild alkaline baking soda rubbed over painful bee stings?', a: 'Sodium bicarbonate baking soda neutralizes acidic bee sting venom', b: 'Baking soda amplifies vibration hertz frequency', c: 'Baking soda freezes subcutaneous blood flow', d: 'Alkaline salt generates dry electric charges', topic: 'Neutralization' },
    { q: 'Which abundant gas forms roughly seventy eight percent of Earth atmosphere?', a: 'Nitrogen atmospheric gas makes up seventy eight percent air volume', b: 'Methane vapor constitutes most clean air', c: 'Camphor vapor fills upper stratospheric winds', d: 'Steam fills eighty percent of polar skies', topic: 'Atmosphere' },
    { q: 'How does the upper stratospheric ozone layer safeguard terrestrial ecosystems?', a: 'Ozone stratospheric layers shield crops from ultraviolet radiation rays', b: 'Ozone pulls lunar ocean tides upward', c: 'Ozone condenses volcanic steam inside mines', d: 'Ozone powers bicycle speedometers', topic: 'Ozone Layer' },
    { q: 'What geological shifts beneath continents generate damaging earthquakes?', a: 'Crustal tectonic plate movement triggers seismic earthquake waves', b: 'Evaporating seawater shakes inland mountain peaks', c: 'Tree belts crack molten iron cores', d: 'Planetary rings deflect continental shelves', topic: 'Earthquakes' },
    { q: 'Which meteorological device spins its cups to measure wind speed?', a: 'Anemometer rotating cups measure atmospheric wind speed velocity', b: 'Rain gauge cups capture volcanic lava', c: 'Dry cell cups compute humidity percentage', d: 'Prism cups separate thunder sound frequencies', topic: 'Anemometer' },
    { q: 'What simple weather instrument records daily monsoon rainfall depth?', a: 'Rain gauge funnels collect daily monsoon precipitation depth', b: 'Screw gauges measure cloud droplet density', c: 'Burette flasks measure windstorm direction', d: 'Tidal mirrors weigh rainwater evaporation', topic: 'Rain Gauge' },
    { q: 'Which semiconductor material transforms sunlight directly inside solar panels?', a: 'Silicon quartz sand crystals power solar photovoltaic panels', b: 'Lodestone ores power rooftop inverters', c: 'Vulcanized rubber stores photovoltaic current', d: 'Sodium baking soda heats silicon glass', topic: 'Solar Panels' },
    { q: 'Which fuel gas is harvested from anaerobic biogas waste digesters?', a: 'Biogas anaerobic digesters produce clean methane cooking fuel', b: 'Digesters yield pure liquid mercury', c: 'Waste pits extract iodized table minerals', d: 'Anaerobic tanks emit toxic lead vapors', topic: 'Biogas' },
    { q: 'How does planting shelter tree belts protect agricultural farmland?', a: 'Reforestation tree belts prevent fertile topsoil erosion losses', b: 'Tree roots magnetize underground iron ore', c: 'Tree leaves convert nitrogen into quartz', d: 'Timber belts block lunar tidal waves', topic: 'Reforestation' },
    { q: 'Which solar system world revolves fastest around our Sun without moons?', a: 'Mercury closest inner planet orbits Sun fastest without moons', b: 'Saturn orbits inside asteroid lava rings', c: 'Halley planet spins between ocean tides', d: 'Jupiter orbits closest with zero satellites', topic: 'Mercury' },
    { q: 'What composes the shimmering concentric rings encircling planet Saturn?', a: 'Saturn rings contain icy orbiting rock fragments', b: 'Saturn rings glow from tungsten filaments', c: 'Saturn rings hold methane biogas tanks', d: 'Saturn loops form solid silicon plates', topic: 'Saturn Rings' },
    { q: 'What orbital periodicity characterizes famous Halley comet appearances?', a: 'Halley periodic comet returns near Earth every seventy six years', b: 'Halley returns across skies every hundred days', c: 'Comets orbit Earth monthly like tides', d: 'Halley repeats only every ten centuries', topic: 'Halley Comet' },
    { q: 'Which astronomical pull creates rhythmic twice daily coastal ocean tides?', a: 'Tidal ocean bulges rise under lunar gravitational pull', b: 'Sonar transducers lift coastal harbor tides', c: 'Deep wind turbines raise midnight ocean levels', d: 'Polar ice magnets tug marine tides', topic: 'Ocean Tides' },
    { q: 'How do mountain waterfalls generate grid electricity inside dams?', a: 'Kinetic moving waterfall turbine blades spin hydroelectric generators', b: 'Falling water freezes bismuth copper magnets', c: 'Dams ferment biogas inside reservoir pipes', d: 'Turbulent falls refract ultraviolet ozone', topic: 'Hydroelectric' },
    { q: 'Which renewable underground thermal resource spins geothermal power turbines?', a: 'Geothermal underground steam wells heat turbine power stations', b: 'Tectonic camphor wells power coal locomotives', c: 'Clay pot springs generate microwave rays', d: 'Deep sea worms illuminate thermal vents', topic: 'Geothermal' },
    { q: 'Which deficiency gum disorder is prevented by vitamin ascorbic citrus fruits?', a: 'Vitamin ascorbic citrus fruits prevent bleeding scurvy gums', b: 'Citrus prevents metallic magnetic pole rust', c: 'Ascorbic acid stops mountain soil erosion', d: 'Oranges prevent human bone fractures exclusively', topic: 'Vitamins' },
    { q: 'Which essential dietary mineral builds strong calcified human bones?', a: 'Calcium mineral dairy foods strengthen growing skeletal bones', b: 'Iodine liquid fuels gastric muscle movement', c: 'Silicon powder reinforces fingernail growth', d: 'Sulfur crystals brighten dental enamel', topic: 'Calcium' },
    { q: 'Why does public health fortify cooking salt with iodine mineral?', a: 'Iodine iodized table salt prevents thyroid goitre swelling', b: 'Iodine cures dental bacterial plaque instantly', c: 'Iodized brine powers household dry cells', d: 'Iodine shields farmland topsoil from rain', topic: 'Iodine' },
    { q: 'What does thermal pasteurization accomplish in commercial milk processing?', a: 'Pasteurization mild heating kills harmful milk bacteria safely', b: 'Pasteurization turns fresh milk into methane', c: 'Heating freezes butterfat inside glass churns', d: 'Boiling separates milk pigments on filter paper', topic: 'Pasteurization' },
    { q: 'How do childhood vaccines protect citizens against infectious diseases?', a: 'Vaccination weak antigens build lasting adaptive immune memory', b: 'Vaccines inject magnetic iron filings into veins', c: 'Antigens replace hydrochloric gastric secretions', d: 'Vaccines increase arterial hemoglobin iron count', topic: 'Vaccination' },
    { q: 'Why do arid farms adopt modern agricultural drip irrigation tubes?', a: 'Drip irrigation pipes deliver water drops directly near plant roots', b: 'Drip tubes spray nitrogen vapor into clouds', c: 'Irrigation hoses cool solar silicon wafers', d: 'Pipes convert topsoil into clay pottery', topic: 'Drip Irrigation' },
    { q: 'How do earthworm vermicompost pits benefit organic vegetable gardens?', a: 'Compost earthworm vermicompost enriches organic garden soil nutrients', b: 'Earthworms synthesize tungsten bulb coils', c: 'Compost pits extract stratospheric ozone molecules', d: 'Vermicompost chills underground geothermal wells', topic: 'Vermicompost' },
    { q: 'What acoustic physical factor raises perceived musical sound pitch?', a: 'Acoustics sound pitch rises with higher vibration frequency hertz', b: 'Sound pitch grows with earthen clay coolness', c: 'Higher iodine salt lowers acoustic pitch', d: 'Pitch rises inside dark prism shadows', topic: 'Sound Pitch' },
    { q: 'Which marine acoustic technique charts deep submarine ocean floor trenches?', a: 'Ultrahigh sonar sound waves map deep ocean floor trenches', b: 'Solar photovoltaic arrays photograph abyssal floors', c: 'Camphor submarines sniff benthic mineral salt', d: 'Rain gauges weigh deep ocean currents', topic: 'Sonar' },
  ];

  const result: any[] = [];
  for (let i = 0; i < count; i++) {
    const f = specs[(i + offset) % specs.length];
    result.push({
      question: f.q,
      options: [f.a, f.b, f.c, f.d],
      correctAnswer: 0,
      explanation: `Per the Samacheer Kalvi textbook unit: "${f.a}" accurately answers the concept on ${f.topic}. Options B, C, and D describe distinct unrelated phenomena.`,
      incorrectOptionReasons: {
        B: `"${f.b}" pertains to an unrelated scientific principle.`,
        C: `"${f.c}" does not satisfy the definition in ${f.topic}.`,
        D: `"${f.d}" belongs to a different phenomenon altogether.`,
      },
      syllabusReference: 'TNPSC Group 1 - Class 6 Science - General Revision',
      topic: f.topic,
      sourcePage: (i % 2) + 1,
      difficulty: i % 3 === 0 ? 'Easy' : i % 3 === 1 ? 'Medium' : 'Hard',
      questionType: i % 2 === 0 ? 'Conceptual' : 'Factual',
    });
  }
  return result;
}

async function waitForWorkflowTerminal(workflowId: string, timeoutMs = 120_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const wf = await aiWorkflowOrchestratorService.getWorkflow(workflowId);
    if (wf && ['awaiting_approval', 'completed', 'failed', 'stopped', 'rejected'].includes(wf.status)) {
      return wf;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Workflow ${workflowId} did not settle within ${timeoutMs}ms`);
}

async function main() {
  const originalNvidiaKey = process.env.NVIDIA_API_KEY;
  const originalNvidiaBaseUrl = process.env.NVIDIA_BASE_URL;
  const originalNvidiaModel = process.env.NVIDIA_MODEL;
  const liveKeyWasConfigured = Boolean(originalNvidiaKey && originalNvidiaKey.trim().length >= 16);

  const origConfigs = (
    await pool.query('SELECT provider, model, is_active, status, status_message FROM ai_provider_configs')
  ).rows;
  const adminRow = (await pool.query('SELECT username FROM admin_users ORDER BY id ASC LIMIT 1')).rows[0];
  assert.ok(adminRow?.username, 'Admin user required for workflow DB persistence test');

  const uniqueTag = `__test_nemotron_${Date.now()}`;
  const createdQuestionIds: number[] = [];
  const createdWorkflowIds: string[] = [];
  const origGeminiMethod = GeminiProviderService.prototype.generateTextWithMetadata;
  let geminiInvocationCount = 0;

  // Scenario controls for local HTTP mock server
  let mockMode:
    | 'auth_401'
    | 'not_found_404'
    | 'rate_limit_429_then_ok'
    | 'server_503_then_ok'
    | 'slow_timeout'
    | 'mcq_10'
    | 'mcq_50' = 'mcq_10';
  let requestCounter = 0;
  let issuedQuestionsCounter = 0;
  const recordedRequests: Array<{ url: string; method: string; authHeader: string; model: string }> = [];

  const mockServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', async () => {
      requestCounter++;
      let parsedBody: any = {};
      try {
        parsedBody = JSON.parse(body || '{}');
      } catch {
        parsedBody = {};
      }
      recordedRequests.push({
        url: req.url || '',
        method: req.method || '',
        authHeader: String(req.headers.authorization || ''),
        model: String(parsedBody?.model || ''),
      });

      if (mockMode === 'auth_401') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Invalid NVIDIA NIM API key' } }));
        return;
      }

      if (mockMode === 'not_found_404') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Model nvidia/unknown-model not found' } }));
        return;
      }

      if (mockMode === 'rate_limit_429_then_ok' && requestCounter === 1) {
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '1' });
        res.end(JSON.stringify({ error: { message: 'Rate limit exceeded' } }));
        return;
      }

      if (mockMode === 'server_503_then_ok' && requestCounter === 1) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Upstream NVIDIA GPU worker overloaded' } }));
        return;
      }

      if (mockMode === 'slow_timeout') {
        await new Promise((r) => setTimeout(r, 1500));
        if (res.writableEnded) return;
      }

      const promptText = String(parsedBody?.messages?.[1]?.content || parsedBody?.messages?.[0]?.content || '');
      const countMatch = promptText.match(/Generate\s+(?:exactly\s+)?(\d+)/i);
      const reqCount = countMatch ? Math.min(25, Math.max(1, Number(countMatch[1]))) : 10;

      let poolItems: any[] = [];
      if (mockMode === 'mcq_10' && issuedQuestionsCounter === 0) {
        const clean8 = buildEnglishMcqPool(Math.max(1, reqCount - 2), 0);
        issuedQuestionsCounter = clean8.length;
        poolItems = [
          ...clean8,
          // Deliberate duplicate of item 0 + invalid <4-option item to prove independent backend verification triggers top-up
          { ...clean8[0] },
          { question: 'Invalid item without 4 distinct options?', options: ['A', 'A'], correctAnswer: 0, explanation: 'Invalid' },
        ];
      } else {
        poolItems = buildEnglishMcqPool(reqCount, issuedQuestionsCounter);
        issuedQuestionsCounter += reqCount;
      }

      const contentPayload =
        mockMode === 'rate_limit_429_then_ok' || mockMode === 'server_503_then_ok'
          ? JSON.stringify({ status: 'ok', message: 'NVIDIA Nemotron connection successful' })
          : `<think>Verifying facts strictly from textbook excerpt...</think>\n\`\`\`json\n${JSON.stringify({
              questions: poolItems,
            })}\n\`\`\``;

      res.writeHead(200, {
        'Content-Type': 'application/json',
        'x-request-id': `mock_nvcf_${requestCounter}`,
      });
      res.end(
        JSON.stringify({
          id: `chatcmpl_mock_${requestCounter}`,
          model: parsedBody?.model || NEMOTRON_DEFAULT_MODEL,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: contentPayload },
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 450,
            completion_tokens: 820,
            total_tokens: 1270,
          },
        })
      );
    });
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const address = mockServer.address() as any;
  const mockBaseUrl = `http://127.0.0.1:${address.port}/v1`;

  try {
    // 1. Config, Factory & Key Masking
    assert.equal(NEMOTRON_DEFAULT_BASE_URL, 'https://integrate.api.nvidia.com/v1');
    assert.equal(NEMOTRON_DEFAULT_MODEL, 'nvidia/nemotron-3-ultra-550b-a55b');
    assert.equal(AIProviderFactory.getProvider('nemotron').name, 'nemotron');
    assert.equal(AIProviderFactory.getProvider('nvidia-nemotron').name, 'nemotron');
    assert.equal(maskNvidiaApiKey('nvapi-1234567890abcdefXYZ'), 'nvapi-12••••••••••••dXYZ'.slice(0, 8) + '••••••••••••' + 'nvapi-1234567890abcdefXYZ'.slice(-4));
    assert.equal(validateNvidiaBaseUrl('http://evil.example.com/v1').valid, false);
    assert.equal(validateNvidiaBaseUrl('https://integrate.api.nvidia.com/v1').valid, true);
    assert.equal(validateNvidiaBaseUrl(mockBaseUrl).valid, true);

    const allStatuses = await AIProviderFactory.getAllStatuses();
    assert.ok(allStatuses.some((s) => s.provider === 'nemotron'), 'nemotron present in getAllStatuses');
    assert.ok(allStatuses.some((s) => s.provider === 'gemini'), 'gemini regression: present');
    assert.ok(allStatuses.some((s) => s.provider === 'ollama'), 'ollama regression: present');

    const nemPrompts = await AIPromptsService.getCurrentPrompts('nemotron');
    assert.ok(nemPrompts.length >= 4, 'Nemotron default prompts seeded cleanly');

    // Spy on Gemini to prove ZERO silent fallback
    GeminiProviderService.prototype.generateTextWithMetadata = async function (...args: any[]) {
      geminiInvocationCount++;
      return origGeminiMethod.apply(this, args as any);
    };

    // Configure Nemotron against local mock loopback URL (never logs raw key)
    process.env.NVIDIA_API_KEY = 'nvapi-test-key-0123456789abcdef';
    process.env.NVIDIA_BASE_URL = mockBaseUrl;
    process.env.NVIDIA_MODEL = NEMOTRON_DEFAULT_MODEL;
    resetBreakerForTests('nemotron_api');

    // 2. Resilient JSON Parsing Tests (no native Structured Outputs)
    const thinkAndFence = parseNemotronJsonResponse<{ questions: any[] }>(
      `<think>Analyzing question structure...</think>\n\`\`\`json\n{"questions": [{"question": "Q1?", "options": ["A","B","C","D"], "correctAnswer": 0,},]}\n\`\`\``
    );
    assert.equal(thinkAndFence.questions.length, 1);

    const salvagedTruncated = parseNemotronJsonResponse<any[]>(
      `[{"question":"Valid 1?","options":["A","B","C","D"],"correctAnswer":0,"explanation":"Exp 1"},{"question":"Broken truncated`
    );
    assert.equal(salvagedTruncated.length, 1);
    assert.equal(salvagedTruncated[0].question, 'Valid 1?');

    // 3. Error Classification & Non-Retryable Checks (401 & 404 must stop after 1 request)
    mockMode = 'auth_401';
    requestCounter = 0;
    await assert.rejects(
      () =>
        NemotronService.generateText('Hello', {
          retryCount: 2,
          timeoutMs: 10_000,
        }),
      (err: any) => err instanceof NemotronHttpError && err.statusCode === 401 && /HTTP 401/.test(err.message)
    );
    assert.equal(requestCounter, 1, 'HTTP 401 must NOT retry');

    mockMode = 'not_found_404';
    requestCounter = 0;
    await assert.rejects(
      () =>
        NemotronService.generateText('Hello', {
          retryCount: 2,
          timeoutMs: 10_000,
        }),
      (err: any) => err instanceof NemotronHttpError && err.statusCode === 404
    );
    assert.equal(requestCounter, 1, 'HTTP 404 must NOT retry');

    // 4. Retryable 429 Respecting Retry-After + 503 Backoff Recovery
    mockMode = 'rate_limit_429_then_ok';
    requestCounter = 0;
    const recovered429 = await NemotronService.generateJson<any>('ping', { retryCount: 2, timeoutMs: 10_000 });
    assert.equal(recovered429.status, 'ok');
    assert.equal(requestCounter, 2, 'HTTP 429 should retry and succeed on 2nd attempt');

    mockMode = 'server_503_then_ok';
    requestCounter = 0;
    const recovered503 = await NemotronService.generateJson<any>('ping', { retryCount: 2, timeoutMs: 10_000 });
    assert.equal(recovered503.status, 'ok');
    assert.equal(requestCounter, 2, 'HTTP 503 should retry and succeed on 2nd attempt');

    // 5. Missing Key must fail loudly without Gemini fallback
    process.env.NVIDIA_API_KEY = '';
    await assert.rejects(
      () =>
        aiWorkflowOrchestratorService.startWorkflow(
          {
            category: 'group1',
            standard: 6,
            subject: 'General Studies',
            unitId: 1,
            lessonTitle: `${uniqueTag}_missing_key`,
            language: 'english',
            questionCount: 10,
            difficulty: 'Medium',
            provider: 'nemotron',
            customText: SAMPLE_SCIENCE_PASSAGE,
          },
          adminRow.username
        ),
      /NVIDIA Nemotron|NVIDIA_API_KEY/i
    );
    assert.equal(geminiInvocationCount, 0, 'Missing Nemotron key must NEVER fall back to Gemini');

    // 6. 10-Question Generation + Token Logging + Zero Gemini Fallback
    process.env.NVIDIA_API_KEY = 'nvapi-test-key-0123456789abcdef';
    mockMode = 'mcq_10';
    issuedQuestionsCounter = 0;
    recordedRequests.length = 0;

    const gen10 = await generateMcqs({
      provider: 'nemotron',
      modelId: NEMOTRON_DEFAULT_MODEL,
      category: 'group1',
      standard: 6,
      subject: 'Science',
      unitId: 1,
      lessonTitle: `${uniqueTag}_10q`,
      language: 'english',
      count: 10,
      difficulty: 'Mixed',
      textbookContent: SAMPLE_SCIENCE_PASSAGE,
    });

    assert.equal(gen10.generatedCount, 10, '10-question request should produce 10 valid English MCQs');
    assert.ok(gen10.questions.every((q) => q.aiProvider === 'nemotron'), 'All items stamped with aiProvider=nemotron');
    assert.ok(gen10.questions.every((q) => q.options.length === 4), 'All items have 4 options');
    assert.ok(gen10.questions.every((q) => q.explanation.trim().length > 20), 'All items have detailed explanation');
    assert.ok(
      recordedRequests.some(
        (r) =>
          r.url === '/v1/chat/completions' &&
          r.method === 'POST' &&
          r.authHeader === 'Bearer nvapi-test-key-0123456789abcdef' &&
          r.model === NEMOTRON_DEFAULT_MODEL
      ),
      'Verified POST /chat/completions payload with Bearer key and Nemotron model'
    );
    assert.equal(geminiInvocationCount, 0, 'Zero Gemini calls during Nemotron 10-question generation');
    const lastMeta = NemotronService.getLastExecutionMeta();
    assert.ok(lastMeta?.usage && lastMeta.usage.totalTokens > 0, 'Token usage captured in telemetry');

    const logRes = await pool.query(
      `SELECT provider, model, status, items_count, token_usage
       FROM ai_generation_logs
       WHERE lesson_title = $1
       ORDER BY id DESC LIMIT 1`,
      [`${uniqueTag}_10q`]
    );
    assert.equal(logRes.rows[0]?.provider, 'nemotron');
    assert.equal(logRes.rows[0]?.status, 'success');

    // 7. 50-Question Full Stage 7 Workflow + Staging DB Verification + Zero Auto-Publish
    mockMode = 'mcq_50';
    issuedQuestionsCounter = 0;
    await AIProviderConfigService.updateProviderConfig('nemotron', { isActive: true });

    const wf50 = await aiWorkflowOrchestratorService.startWorkflow(
      {
        category: 'group1',
        standard: 12,
        subject: '__Test_Nemotron_Science',
        unitId: 99,
        lessonTitle: `${uniqueTag}_50q`,
        language: 'english',
        questionCount: 50,
        difficulty: 'Mixed',
        provider: 'nemotron',
        customText: SAMPLE_SCIENCE_PASSAGE,
      },
      adminRow.username
    );
    createdWorkflowIds.push(wf50.workflowId);

    const settled50 = await waitForWorkflowTerminal(wf50.workflowId, 120_000);
    assert.equal(settled50.status, 'awaiting_approval', `Expected awaiting_approval, got ${settled50.status}: ${settled50.rejectionReason || ''}`);
    const stage7 = settled50.stages.find((s) => s.key === 'gemini_mcq_generator');
    assert.ok(stage7?.name.includes('NVIDIA Nemotron'), `Stage 7 name should reflect Nemotron, got: ${stage7?.name}`);
    assert.equal(settled50.stagedQuestionIds.length, 50, 'Expected 50 uniquely verified staged questions');
    assert.equal(settled50.publishedQuestionIds.length, 0, 'Must NEVER auto-publish questions');
    createdQuestionIds.push(...settled50.stagedQuestionIds);

    const dbRowsRes = await pool.query(
      `SELECT id, status, ai_provider, language, question_text
       FROM questions
       WHERE id = ANY($1::int[])`,
      [settled50.stagedQuestionIds]
    );
    assert.equal(dbRowsRes.rows.length, 50);
    assert.ok(dbRowsRes.rows.every((r) => r.status === 'staging'), 'All DB rows must remain in staging');
    assert.ok(dbRowsRes.rows.every((r) => r.ai_provider === 'nemotron'), 'All DB rows tagged ai_provider=nemotron');
    assert.ok(dbRowsRes.rows.every((r) => r.language === 'english'), 'All DB rows language=english');
    const distinctNormalized = new Set(dbRowsRes.rows.map((r) => String(r.question_text).trim().toLowerCase()));
    assert.equal(distinctNormalized.size, 50, 'Zero duplicate question texts persisted');
    assert.equal(geminiInvocationCount, 0, 'Gemini was never invoked across 10Q + 50Q Nemotron workflows');

    // 8. Optional Live NVIDIA API Connectivity Test (only if real key already exists in environment)
    let liveTestSummary = 'SKIPPED (NVIDIA_API_KEY not set in backend/.env)';
    if (liveKeyWasConfigured && originalNvidiaKey) {
      process.env.NVIDIA_API_KEY = originalNvidiaKey;
      if (originalNvidiaBaseUrl !== undefined) process.env.NVIDIA_BASE_URL = originalNvidiaBaseUrl;
      else delete process.env.NVIDIA_BASE_URL;
      if (originalNvidiaModel !== undefined) process.env.NVIDIA_MODEL = originalNvidiaModel;
      else delete process.env.NVIDIA_MODEL;

      const liveConn = await NemotronService.testConnection(originalNvidiaKey, NEMOTRON_DEFAULT_MODEL, NEMOTRON_DEFAULT_BASE_URL);
      assert.equal(liveConn.success, true, `Live NVIDIA test failed: ${liveConn.message}`);
      liveTestSummary = `PASS (${liveConn.model}, ${liveConn.latencyMs}ms)`;
    }

    console.log(
      JSON.stringify(
        {
          suite: 'nemotron-integration.test.ts',
          status: 'PASS',
          checks: {
            configAndFactory: 'PASS',
            jsonRepairAndTruncatedSalvage: 'PASS',
            error401And404NonRetryable: 'PASS',
            rateLimit429RetryAfterAnd503Recovery: 'PASS',
            zeroSilentGeminiFallback: 'PASS',
            mcq10GenerationAndTelemetry: 'PASS',
            mcq50Stage7WorkflowAndStaging: 'PASS',
            liveNvidiaApiCheck: liveTestSummary,
          },
          geminiCallsDuringNemotronRun: geminiInvocationCount,
        },
        null,
        2
      )
    );
  } finally {
    GeminiProviderService.prototype.generateTextWithMetadata = origGeminiMethod;
    mockServer.close();

    if (originalNvidiaKey !== undefined) process.env.NVIDIA_API_KEY = originalNvidiaKey;
    else delete process.env.NVIDIA_API_KEY;
    if (originalNvidiaBaseUrl !== undefined) process.env.NVIDIA_BASE_URL = originalNvidiaBaseUrl;
    else delete process.env.NVIDIA_BASE_URL;
    if (originalNvidiaModel !== undefined) process.env.NVIDIA_MODEL = originalNvidiaModel;
    else delete process.env.NVIDIA_MODEL;

    // Clean up temporary test artifacts cleanly
    if (createdQuestionIds.length > 0) {
      await pool.query('DELETE FROM questions WHERE id = ANY($1::int[])', [createdQuestionIds]).catch(() => {});
    }
    for (const wfId of createdWorkflowIds) {
      await pool.query('DELETE FROM ai_workflow_runs WHERE workflow_id = $1', [wfId]).catch(() => {});
    }
    await pool.query('DELETE FROM ai_generation_logs WHERE lesson_title LIKE $1', [`${uniqueTag}%`]).catch(() => {});

    // Restore original ai_provider_configs active state & model
    for (const row of origConfigs) {
      await pool
        .query(
          `UPDATE ai_provider_configs
           SET is_active = $2, model = $3, status = $4, status_message = $5, updated_at = CURRENT_TIMESTAMP
           WHERE provider = $1`,
          [row.provider, row.is_active, row.model, row.status, row.status_message]
        )
        .catch(() => {});
    }
    if (!origConfigs.some((r) => r.provider === 'nemotron')) {
      await pool.query("DELETE FROM ai_provider_configs WHERE provider = 'nemotron'").catch(() => {});
    }

    await pool.end();
  }
}

main().catch((err) => {
  console.error('[nemotron-integration.test.ts FAILED]:', err);
  process.exit(1);
});
