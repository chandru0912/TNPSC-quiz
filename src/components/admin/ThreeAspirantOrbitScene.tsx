import React, { useEffect, useRef, useState, useCallback } from 'react';
import * as THREE from 'three';

export type OrbitDepartmentId =
  | 'central_orbit'
  | 'dept_question_bank'
  | 'dept_study_notes'
  | 'dept_mock_tests'
  | 'dept_previous_papers';

export type OrbitAgentId =
  | 'orbit_head'
  | 'agent_a1_syllabus'
  | 'agent_a2_generation'
  | 'agent_a3_verification'
  | 'agent_a4_duplicate'
  | 'agent_a5_publishing'
  | 'agent_b1_textbook'
  | 'agent_b2_extraction'
  | 'agent_b3_notes_gen'
  | 'agent_b4_notes_verify'
  | 'agent_b5_notes_publish'
  | 'agent_c1_planner'
  | 'agent_c2_generator'
  | 'agent_c3_validator'
  | 'agent_c4_reviewer'
  | 'agent_c5_publisher'
  | 'agent_d1_collector'
  | 'agent_d2_extractor'
  | 'agent_d3_verifier'
  | 'agent_d4_organizer'
  | 'agent_d5_publisher';

export type OrbitAgentStatus =
  | 'IDLE'
  | 'WORKING'
  | 'VERIFYING'
  | 'PROCESSING'
  | 'STAGING'
  | 'WAITING_FOR_APPROVAL'
  | 'PUBLISHING'
  | 'COMPLETED'
  | 'FAILED'
  | 'PAUSED';

export interface SceneDepartment {
  departmentId: OrbitDepartmentId;
  name: string;
  accentColor: string;
  position: 'center' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
  status: OrbitAgentStatus;
  activeAgents: number;
  totalAgents: number;
  stagedContentCount: number;
}

export interface SceneAgent {
  agentId: OrbitAgentId;
  departmentId: OrbitDepartmentId;
  code: string;
  displayName: string;
  accentColor: string;
  status: OrbitAgentStatus;
  progressPercent: number;
  currentTaskSummary: string | null;
}

interface ThreeAspirantOrbitSceneProps {
  departments: SceneDepartment[];
  agents: SceneAgent[];
  selectedDepartmentId: OrbitDepartmentId | null;
  selectedAgentId: OrbitAgentId | null;
  onSelectDepartment: (departmentId: OrbitDepartmentId) => void;
  onSelectAgent: (agentId: OrbitAgentId) => void;
  connectionLost?: boolean;
}

const ISLAND_COORDS: Record<OrbitDepartmentId, { x: number; z: number; hex: number }> = {
  central_orbit: { x: 0, z: 0, hex: 0x38bdf8 },
  dept_question_bank: { x: -7.8, z: -6.4, hex: 0xf59e0b },
  dept_study_notes: { x: 7.8, z: -6.4, hex: 0x22d3ee },
  dept_mock_tests: { x: -7.8, z: 6.4, hex: 0x818cf8 },
  dept_previous_papers: { x: 7.8, z: 6.4, hex: 0x34d399 },
};

const ACTIVE_STATUSES = new Set<OrbitAgentStatus>([
  'WORKING',
  'VERIFYING',
  'PROCESSING',
  'STAGING',
  'PUBLISHING',
]);

function getStatusColorHex(status: OrbitAgentStatus): number {
  switch (status) {
    case 'WORKING':
    case 'PROCESSING':
      return 0x38bdf8;
    case 'VERIFYING':
      return 0xa78bfa;
    case 'STAGING':
    case 'WAITING_FOR_APPROVAL':
      return 0xf59e0b;
    case 'PUBLISHING':
    case 'COMPLETED':
      return 0x10b981;
    case 'FAILED':
      return 0xef4444;
    case 'PAUSED':
      return 0x64748b;
    default:
      return 0x38bdf8;
  }
}

function createRoundedSquareShape(size: number, radius: number): THREE.Shape {
  const s = new THREE.Shape();
  const h = size / 2;
  s.moveTo(-h + radius, -h);
  s.lineTo(h - radius, -h);
  s.quadraticCurveTo(h, -h, h, -h + radius);
  s.lineTo(h, h - radius);
  s.quadraticCurveTo(h, h, h - radius, h);
  s.lineTo(-h + radius, h);
  s.quadraticCurveTo(-h, h, -h, h - radius);
  s.lineTo(-h, -h + radius);
  s.quadraticCurveTo(-h, -h, -h + radius, -h);
  return s;
}

function createHexagonShape(radius: number): THREE.Shape {
  const s = new THREE.Shape();
  for (let i = 0; i < 6; i++) {
    const angle = (i * Math.PI) / 3 + Math.PI / 6;
    const x = Math.cos(angle) * radius;
    const y = Math.sin(angle) * radius;
    if (i === 0) s.moveTo(x, y);
    else s.lineTo(x, y);
  }
  s.closePath();
  return s;
}

interface ProjectedLabel {
  departmentId: OrbitDepartmentId;
  name: string;
  accentColor: string;
  status: OrbitAgentStatus;
  activeAgents: number;
  totalAgents: number;
  x: number;
  y: number;
  visible: boolean;
}

export const ThreeAspirantOrbitScene: React.FC<ThreeAspirantOrbitSceneProps> = ({
  departments,
  agents,
  selectedDepartmentId,
  selectedAgentId,
  onSelectDepartment,
  onSelectAgent,
  connectionLost = false,
}) => {
  const mountRef = useRef<HTMLDivElement>(null);
  const [webglFailed, setWebglFailed] = useState(false);
  const [force2D, setForce2D] = useState(false);
  const [labels, setLabels] = useState<ProjectedLabel[]>([]);
  const [hoveredName, setHoveredName] = useState<string | null>(null);

  const departmentsRef = useRef(departments);
  const agentsRef = useRef(agents);
  const selectedDeptRef = useRef(selectedDepartmentId);
  const selectedAgentRef = useRef(selectedAgentId);
  const onSelectDeptRef = useRef(onSelectDepartment);
  const onSelectAgentRef = useRef(onSelectAgent);

  departmentsRef.current = departments;
  agentsRef.current = agents;
  selectedDeptRef.current = selectedDepartmentId;
  selectedAgentRef.current = selectedAgentId;
  onSelectDeptRef.current = onSelectDepartment;
  onSelectAgentRef.current = onSelectAgent;

  const resetCameraRef = useRef<(() => void) | null>(null);

  const handleResetView = useCallback(() => {
    resetCameraRef.current?.();
  }, []);

  useEffect(() => {
    if (force2D || webglFailed) return;
    const container = mountRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    } catch {
      setWebglFailed(true);
      return;
    }

    const width = container.clientWidth || 960;
    const height = container.clientHeight || 560;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x030612);
    scene.fog = new THREE.FogExp2(0x030612, 0.015);

    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 200);
    const orbitState = {
      theta: Math.PI / 4,
      phi: 0.92,
      radius: 25.5,
      targetTheta: Math.PI / 4,
      targetPhi: 0.92,
      targetRadius: 25.5,
    };

    const updateCameraPos = () => {
      orbitState.theta += (orbitState.targetTheta - orbitState.theta) * 0.09;
      orbitState.phi += (orbitState.targetPhi - orbitState.phi) * 0.09;
      orbitState.radius += (orbitState.targetRadius - orbitState.radius) * 0.09;
      const sinPhi = Math.sin(orbitState.phi);
      camera.position.set(
        orbitState.radius * sinPhi * Math.sin(orbitState.theta),
        orbitState.radius * Math.cos(orbitState.phi),
        orbitState.radius * sinPhi * Math.cos(orbitState.theta)
      );
      camera.lookAt(0, 0.4, 0);
    };
    resetCameraRef.current = () => {
      orbitState.targetTheta = Math.PI / 4;
      orbitState.targetPhi = 0.92;
      orbitState.targetRadius = 25.5;
    };

    // Lighting — futuristic space glow
    scene.add(new THREE.AmbientLight(0x8ba6d6, 0.85));
    const keyLight = new THREE.DirectionalLight(0xdbeafe, 1.35);
    keyLight.position.set(12, 24, 14);
    scene.add(keyLight);

    const cyanFill = new THREE.PointLight(0x38bdf8, 4.5, 38);
    cyanFill.position.set(0, 6.5, 0);
    scene.add(cyanFill);

    const violetBack = new THREE.PointLight(0x818cf8, 2.2, 42);
    violetBack.position.set(-14, 8, 12);
    scene.add(violetBack);

    // Starfield
    const starCount = 1400;
    const starPositions = new Float32Array(starCount * 3);
    const starColors = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const r = 45 + Math.random() * 65;
      const t = Math.random() * Math.PI * 2;
      const p = Math.acos(2 * Math.random() - 1);
      starPositions[i * 3] = r * Math.sin(p) * Math.cos(t);
      starPositions[i * 3 + 1] = r * Math.cos(p);
      starPositions[i * 3 + 2] = r * Math.sin(p) * Math.sin(t);

      const tint = Math.random();
      starColors[i * 3] = tint > 0.7 ? 0.65 : 0.88;
      starColors[i * 3 + 1] = tint > 0.4 ? 0.88 : 0.94;
      starColors[i * 3 + 2] = 1.0;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(starColors, 3));
    const starMat = new THREE.PointsMaterial({
      size: 0.24,
      vertexColors: true,
      transparent: true,
      opacity: 0.82,
    });
    const starField = new THREE.Points(starGeo, starMat);
    scene.add(starField);

    // Subtle planetary curvature horizon in deep lower-left background (matching reference image)
    const planetGeo = new THREE.SphereGeometry(28, 48, 32);
    const planetMat = new THREE.MeshBasicMaterial({
      color: 0x0a1a3a,
      transparent: true,
      opacity: 0.45,
    });
    const planetMesh = new THREE.Mesh(planetGeo, planetMat);
    planetMesh.position.set(-34, -26, 22);
    scene.add(planetMesh);

    const clickables: THREE.Object3D[] = [];
    const islandGroups = new Map<OrbitDepartmentId, { group: THREE.Group; rim: THREE.Mesh; baseY: number }>();
    const bridgePulses: Array<{
      deptId: OrbitDepartmentId;
      mesh: THREE.Mesh;
      start: THREE.Vector3;
      end: THREE.Vector3;
      phase: number;
    }> = [];
    const robotRefs = new Map<
      OrbitAgentId,
      {
        root: THREE.Group;
        head: THREE.Group;
        leftArm: THREE.Mesh;
        rightArm: THREE.Mesh;
        visorMat: THREE.MeshStandardMaterial;
        haloMat: THREE.MeshBasicMaterial;
        haloMesh: THREE.Mesh;
        screenMat: THREE.MeshBasicMaterial | null;
        baseY: number;
        phase: number;
      }
    >();

    // Helper: Build cute miniature rounded AI robot (matching reference image style!)
    const buildRobot = (
      agentId: OrbitAgentId,
      deptId: OrbitDepartmentId,
      displayName: string,
      colorHex: number,
      pos: THREE.Vector3,
      rotY: number,
      screenMat: THREE.MeshBasicMaterial | null,
      scale = 1
    ) => {
      const root = new THREE.Group();
      root.position.copy(pos);
      root.rotation.y = rotY;
      root.scale.setScalar(scale);

      // Torso (rounded glossy capsule/cylinder)
      const bodyMat = new THREE.MeshStandardMaterial({
        color: colorHex,
        roughness: 0.3,
        metalness: 0.35,
      });
      const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.27, 0.44, 16), bodyMat);
      torso.position.y = 0.32;
      torso.userData = { type: 'agent', agentId, departmentId: deptId, label: displayName };
      root.add(torso);
      clickables.push(torso);

      // Head group
      const head = new THREE.Group();
      head.position.y = 0.74;
      const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.31, 20, 16), bodyMat);
      helmet.scale.set(1.06, 0.94, 0.98);
      helmet.userData = { type: 'agent', agentId, departmentId: deptId, label: displayName };
      head.add(helmet);
      clickables.push(helmet);

      // Glossy dark face visor
      const visorMat = new THREE.MeshStandardMaterial({
        color: 0x070d1d,
        emissive: 0x38bdf8,
        emissiveIntensity: 0.45,
        roughness: 0.15,
        metalness: 0.8,
      });
      const visor = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.17, 0.16), visorMat);
      visor.position.set(0, -0.02, 0.23);
      head.add(visor);

      // Glowing eyes on visor
      const eyeMat = new THREE.MeshBasicMaterial({ color: 0xe0f2fe });
      const leftEye = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 8), eyeMat);
      leftEye.position.set(-0.09, -0.02, 0.315);
      const rightEye = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 8), eyeMat);
      rightEye.position.set(0.09, -0.02, 0.315);
      head.add(leftEye, rightEye);

      root.add(head);

      // Arms
      const armGeo = new THREE.CapsuleGeometry(0.065, 0.18, 6, 10);
      const leftArm = new THREE.Mesh(armGeo, bodyMat);
      leftArm.position.set(-0.3, 0.36, 0.08);
      leftArm.rotation.x = -0.6;
      const rightArm = new THREE.Mesh(armGeo, bodyMat);
      rightArm.position.set(0.3, 0.36, 0.08);
      rightArm.rotation.x = -0.6;
      root.add(leftArm, rightArm);

      // Status Halo Ring beneath/around robot
      const haloMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.35,
        side: THREE.DoubleSide,
      });
      const haloMesh = new THREE.Mesh(new THREE.RingGeometry(0.34, 0.42, 24), haloMat);
      haloMesh.rotation.x = -Math.PI / 2;
      haloMesh.position.y = 0.03;
      root.add(haloMesh);

      robotRefs.set(agentId, {
        root,
        head,
        leftArm,
        rightArm,
        visorMat,
        haloMat,
        haloMesh,
        screenMat,
        baseY: pos.y,
        phase: Math.random() * Math.PI * 2,
      });

      return root;
    };

    // 1. CENTRAL COMMAND HEXAGON — TNPSC ASPIRANT ORBIT
    const centralGroup = new THREE.Group();
    const hexShape = createHexagonShape(4.0);
    const hexGeo = new THREE.ExtrudeGeometry(hexShape, {
      depth: 0.45,
      bevelEnabled: true,
      bevelThickness: 0.08,
      bevelSize: 0.08,
      bevelSegments: 3,
    });
    hexGeo.rotateX(Math.PI / 2);
    const hexMat = new THREE.MeshStandardMaterial({
      color: 0x10182b,
      roughness: 0.45,
      metalness: 0.55,
    });
    const hexDeck = new THREE.Mesh(hexGeo, hexMat);
    hexDeck.position.y = 0.22;
    hexDeck.userData = { type: 'department', departmentId: 'central_orbit', label: 'TNPSC ASPIRANT ORBIT' };
    centralGroup.add(hexDeck);
    clickables.push(hexDeck);

    // Central glowing neon hex rim
    const hexRimGeo = new THREE.RingGeometry(3.96, 4.14, 6);
    hexRimGeo.rotateX(-Math.PI / 2);
    hexRimGeo.rotateY(Math.PI / 6);
    const hexRimMat = new THREE.MeshBasicMaterial({
      color: 0x60a5fa,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
    });
    const hexRim = new THREE.Mesh(hexRimGeo, hexRimMat);
    hexRim.position.y = 0.26;
    centralGroup.add(hexRim);

    // Vertical Cyan Energy Teleport Beam (Signature visual from reference screenshot!)
    const beamOuterGeo = new THREE.CylinderGeometry(0.42, 0.52, 16, 24, 1, true);
    const beamOuterMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.28,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const beamOuter = new THREE.Mesh(beamOuterGeo, beamOuterMat);
    beamOuter.position.set(0, 8.2, -0.5);
    centralGroup.add(beamOuter);

    const beamCoreGeo = new THREE.CylinderGeometry(0.16, 0.2, 16, 16, 1, true);
    const beamCoreMat = new THREE.MeshBasicMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const beamCore = new THREE.Mesh(beamCoreGeo, beamCoreMat);
    beamCore.position.set(0, 8.2, -0.5);
    centralGroup.add(beamCore);

    // Concentric Glowing Base Rings around Energy Beam
    const ring1 = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.78, 32),
      new THREE.MeshBasicMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.8, side: THREE.DoubleSide })
    );
    ring1.rotation.x = -Math.PI / 2;
    ring1.position.set(0, 0.27, -0.5);
    const ring2 = new THREE.Mesh(
      new THREE.RingGeometry(0.95, 1.08, 32),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.5, side: THREE.DoubleSide })
    );
    ring2.rotation.x = -Math.PI / 2;
    ring2.position.set(0, 0.27, -0.5);
    centralGroup.add(ring1, ring2);

    // Central Command Desk + Orbit Head Robot
    const centralDesk = new THREE.Mesh(
      new THREE.BoxGeometry(1.9, 0.42, 0.72),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4, metalness: 0.6 })
    );
    centralDesk.position.set(0, 0.46, 1.15);
    centralGroup.add(centralDesk);

    const centralScreenMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
    const centralScreen = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.34, 0.05), centralScreenMat);
    centralScreen.position.set(0, 0.82, 1.15);
    centralGroup.add(centralScreen);

    const orbitHeadRobot = buildRobot(
      'orbit_head',
      'central_orbit',
      'TNPSC Aspirant Orbit Head',
      0x8b5cf6,
      new THREE.Vector3(0, 0.25, 0.45),
      0,
      centralScreenMat,
      1.18
    );
    centralGroup.add(orbitHeadRobot);

    scene.add(centralGroup);
    islandGroups.set('central_orbit', { group: centralGroup, rim: hexRim, baseY: 0 });

    // 2. FOUR FLOATING DEPARTMENTAL ISLANDS
    const deptIds: OrbitDepartmentId[] = [
      'dept_question_bank',
      'dept_study_notes',
      'dept_mock_tests',
      'dept_previous_papers',
    ];

    const robotPalette: Record<OrbitDepartmentId, number[]> = {
      central_orbit: [0x8b5cf6],
      dept_question_bank: [0xf97316, 0xfacc15, 0x818cf8, 0xfb923c, 0x38bdf8],
      dept_study_notes: [0x22d3ee, 0xf472b6, 0x38bdf8, 0x2dd4bf, 0xa78bfa],
      dept_mock_tests: [0x60a5fa, 0xfbbf24, 0x818cf8, 0x34d399, 0xc084fc],
      dept_previous_papers: [0x34d399, 0x94a3b8, 0x2dd4bf, 0xa3e635, 0x38bdf8],
    };

    const deptAgentSlots: Array<{ x: number; z: number; rotY: number }> = [
      { x: -1.65, z: -0.9, rotY: 0.2 },
      { x: 0, z: -1.1, rotY: 0 },
      { x: 1.65, z: -0.9, rotY: -0.2 },
      { x: -0.95, z: 1.05, rotY: 0.35 },
      { x: 0.95, z: 1.05, rotY: -0.35 },
    ];

    for (const deptId of deptIds) {
      const coords = ISLAND_COORDS[deptId];
      const deptGroup = new THREE.Group();
      deptGroup.position.set(coords.x, 0, coords.z);

      // Rounded-square floating deck rotated 45 deg for diamond isometric look (matching reference!)
      const sqShape = createRoundedSquareShape(5.5, 0.72);
      const sqGeo = new THREE.ExtrudeGeometry(sqShape, {
        depth: 0.38,
        bevelEnabled: true,
        bevelThickness: 0.07,
        bevelSize: 0.07,
        bevelSegments: 3,
      });
      sqGeo.rotateX(Math.PI / 2);
      const deckMat = new THREE.MeshStandardMaterial({
        color: 0x0f172a,
        roughness: 0.5,
        metalness: 0.5,
      });
      const deck = new THREE.Mesh(sqGeo, deckMat);
      deck.position.y = 0.2;
      deck.userData = { type: 'department', departmentId: deptId, label: deptId };
      deptGroup.add(deck);
      clickables.push(deck);

      // Glowing neon perimeter border
      const rimPoints = sqShape.getPoints(36).map((p) => new THREE.Vector3(p.x, 0.24, p.y));
      const rimCurve = new THREE.CatmullRomCurve3(rimPoints, true);
      const rimGeo = new THREE.TubeGeometry(rimCurve, 72, 0.055, 8, true);
      const rimMat = new THREE.MeshBasicMaterial({
        color: coords.hex,
        transparent: true,
        opacity: 0.82,
      });
      const rimMesh = new THREE.Mesh(rimGeo, rimMat);
      deptGroup.add(rimMesh);

      // Back holographic display board on island
      const boardFrame = new THREE.Mesh(
        new THREE.BoxGeometry(2.1, 0.95, 0.08),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.3, metalness: 0.7 })
      );
      boardFrame.position.set(0, 1.05, -2.15);
      deptGroup.add(boardFrame);

      const boardScreen = new THREE.Mesh(
        new THREE.PlaneGeometry(1.92, 0.78),
        new THREE.MeshBasicMaterial({ color: coords.hex, transparent: true, opacity: 0.35 })
      );
      boardScreen.position.set(0, 1.05, -2.1);
      deptGroup.add(boardScreen);

      // Place the 5 internal robot workers & desks on this department island
      const deptAgents = agentsRef.current.filter((a) => a.departmentId === deptId);
      const colors = robotPalette[deptId];
      deptAgents.slice(0, 5).forEach((ag, idx) => {
        const slot = deptAgentSlots[idx];
        // Desk in front of robot
        const desk = new THREE.Mesh(
          new THREE.BoxGeometry(1.05, 0.34, 0.44),
          new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45, metalness: 0.55 })
        );
        desk.position.set(slot.x, 0.39, slot.z + 0.46);
        deptGroup.add(desk);

        // Glowing miniature monitor
        const screenMat = new THREE.MeshBasicMaterial({ color: coords.hex, transparent: true, opacity: 0.75 });
        const monitor = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.26, 0.04), screenMat);
        monitor.position.set(slot.x, 0.69, slot.z + 0.44);
        deptGroup.add(monitor);

        const robot = buildRobot(
          ag.agentId,
          deptId,
          `${ag.code} · ${ag.displayName}`,
          colors[idx % colors.length],
          new THREE.Vector3(slot.x, 0.22, slot.z),
          slot.rotY,
          screenMat,
          0.95
        );
        deptGroup.add(robot);
      });

      scene.add(deptGroup);
      islandGroups.set(deptId, { group: deptGroup, rim: rimMesh, baseY: 0 });

      // 3. GLOWING CONNECTING BRIDGE from Central Hexagon to this Island
      const startVec = new THREE.Vector3(0, 0.14, 0);
      const endVec = new THREE.Vector3(coords.x, 0.14, coords.z);
      const dir = new THREE.Vector3().subVectors(endVec, startVec);
      const fullLen = dir.length();
      const bridgeStart = startVec.clone().addScaledVector(dir.clone().normalize(), 3.85);
      const bridgeEnd = endVec.clone().addScaledVector(dir.clone().normalize(), -2.85);
      const bridgeLen = bridgeStart.distanceTo(bridgeEnd);

      const bridgeMid = new THREE.Vector3().addVectors(bridgeStart, bridgeEnd).multiplyScalar(0.5);
      const bridgeMesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.92, 0.1, bridgeLen),
        new THREE.MeshStandardMaterial({ color: 0x141e33, roughness: 0.5, metalness: 0.6 })
      );
      bridgeMesh.position.copy(bridgeMid);
      bridgeMesh.lookAt(bridgeEnd);
      scene.add(bridgeMesh);

      // Runway light dots along bridge edges (matching reference screenshot!)
      const dotCount = Math.max(4, Math.floor(fullLen / 1.4));
      for (let d = 1; d < dotCount; d++) {
        const t = d / dotCount;
        const p = new THREE.Vector3().lerpVectors(bridgeStart, bridgeEnd, t);
        const perp = new THREE.Vector3(-dir.z, 0, dir.x).normalize().multiplyScalar(0.38);
        const dotMat = new THREE.MeshBasicMaterial({ color: coords.hex, transparent: true, opacity: 0.7 });
        const d1 = new THREE.Mesh(new THREE.SphereGeometry(0.04, 6, 6), dotMat);
        d1.position.copy(p).add(perp);
        d1.position.y = 0.21;
        const d2 = new THREE.Mesh(new THREE.SphereGeometry(0.04, 6, 6), dotMat);
        d2.position.copy(p).sub(perp);
        d2.position.y = 0.21;
        scene.add(d1, d2);
      }

      // Data-pulse orbs that animate along the bridge ONLY when this department is actively working
      for (let pIdx = 0; pIdx < 2; pIdx++) {
        const orb = new THREE.Mesh(
          new THREE.SphereGeometry(0.16, 12, 12),
          new THREE.MeshBasicMaterial({ color: coords.hex, transparent: true, opacity: 0 })
        );
        orb.position.copy(bridgeStart);
        scene.add(orb);
        bridgePulses.push({
          deptId,
          mesh: orb,
          start: bridgeStart.clone().setY(0.28),
          end: bridgeEnd.clone().setY(0.28),
          phase: pIdx * 0.5,
        });
      }
    }

    // Pointer interaction (orbit drag + raycast click)
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let isDragging = false;
    let dragDistance = 0;
    let lastX = 0;
    let lastY = 0;

    const domEl = renderer.domElement;

    const onPointerDown = (e: PointerEvent) => {
      isDragging = true;
      dragDistance = 0;
      lastX = e.clientX;
      lastY = e.clientY;
    };

    const onPointerMove = (e: PointerEvent) => {
      const rect = domEl.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      if (isDragging) {
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        dragDistance += Math.hypot(dx, dy);
        orbitState.targetTheta -= dx * 0.0065;
        orbitState.targetPhi = Math.max(0.45, Math.min(1.28, orbitState.targetPhi - dy * 0.005));
        lastX = e.clientX;
        lastY = e.clientY;
        return;
      }

      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(clickables, false);
      if (hits.length > 0) {
        domEl.style.cursor = 'pointer';
        setHoveredName(String(hits[0].object.userData?.label || ''));
      } else {
        domEl.style.cursor = 'grab';
        setHoveredName(null);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      const wasClick = isDragging && dragDistance < 6;
      isDragging = false;
      if (!wasClick) return;

      const rect = domEl.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(clickables, false);
      if (hits.length > 0) {
        const ud = hits[0].object.userData;
        if (ud?.type === 'agent' && ud.agentId) {
          onSelectAgentRef.current(ud.agentId as OrbitAgentId);
        } else if (ud?.type === 'department' && ud.departmentId) {
          onSelectDeptRef.current(ud.departmentId as OrbitDepartmentId);
        }
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      orbitState.targetRadius = Math.max(15, Math.min(38, orbitState.targetRadius + e.deltaY * 0.015));
    };

    domEl.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    domEl.addEventListener('wheel', onWheel, { passive: false });

    const onResize = () => {
      if (!container) return;
      const w = container.clientWidth || 960;
      const h = container.clientHeight || 560;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', onResize);

    // Animation Loop
    let rafId = 0;
    const clock = new THREE.Clock();
    let frameCount = 0;
    const tempVec = new THREE.Vector3();

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      const t = clock.getElapsedTime();
      frameCount++;

      updateCameraPos();

      // Subtle space drift
      starField.rotation.y = t * 0.006;

      // Central Energy Beam breathing shimmer
      beamOuterMat.opacity = 0.24 + Math.sin(t * 2.5) * 0.06;
      beamCoreMat.opacity = 0.65 + Math.sin(t * 4.0) * 0.14;
      ring1.scale.setScalar(1 + Math.sin(t * 2.2) * 0.06);
      ring2.scale.setScalar(1 + Math.cos(t * 1.8) * 0.08);

      // Subtle gentle floating motion for islands
      islandGroups.forEach((entry, deptId) => {
        const offset = deptId === 'central_orbit' ? 0 : (coordsHash(deptId) % 5) * 0.7;
        entry.group.position.y = entry.baseY + Math.sin(t * 0.9 + offset) * 0.09;
        const isSelected = selectedDeptRef.current === deptId;
        const mat = entry.rim.material as THREE.MeshBasicMaterial;
        mat.opacity = isSelected ? 1.0 : 0.72 + Math.sin(t * 1.8 + offset) * 0.12;
      });

      // Animate Robots STRICTLY according to real backend status
      const currentAgents = agentsRef.current;
      const agentMap = new Map(currentAgents.map((a) => [a.agentId, a]));
      robotRefs.forEach((r, agentId) => {
        const ag = agentMap.get(agentId);
        const status: OrbitAgentStatus = ag?.status || 'IDLE';
        const statusHex = getStatusColorHex(status);
        r.haloMat.color.setHex(statusHex);
        r.visorMat.emissive.setHex(statusHex);

        const isSel = selectedAgentRef.current === agentId;

        if (status === 'WORKING' || status === 'PROCESSING') {
          // Typing / active workstation motion
          r.root.position.y = r.baseY + Math.abs(Math.sin(t * 5.2 + r.phase)) * 0.08;
          r.leftArm.rotation.x = -0.75 + Math.sin(t * 14 + r.phase) * 0.35;
          r.rightArm.rotation.x = -0.75 + Math.cos(t * 14 + r.phase) * 0.35;
          r.head.rotation.y = Math.sin(t * 3 + r.phase) * 0.14;
          r.visorMat.emissiveIntensity = 0.95;
          r.haloMat.opacity = 0.75 + Math.sin(t * 6) * 0.2;
          r.haloMesh.scale.setScalar(1.08 + Math.sin(t * 5) * 0.08);
          if (r.screenMat) r.screenMat.opacity = 0.95;
        } else if (status === 'VERIFYING') {
          // Scanning / analyzing nod
          r.root.position.y = r.baseY + Math.sin(t * 2.5 + r.phase) * 0.04;
          r.head.rotation.x = Math.sin(t * 4.5 + r.phase) * 0.16;
          r.head.rotation.y = Math.cos(t * 2.8 + r.phase) * 0.25;
          r.visorMat.emissiveIntensity = 1.0;
          r.haloMat.opacity = 0.8;
        } else if (status === 'PUBLISHING') {
          r.root.position.y = r.baseY + Math.sin(t * 6 + r.phase) * 0.11;
          r.leftArm.rotation.x = -1.2;
          r.rightArm.rotation.x = -1.2;
          r.visorMat.emissiveIntensity = 1.1;
          r.haloMat.opacity = 0.9;
        } else if (status === 'WAITING_FOR_APPROVAL' || status === 'STAGING') {
          r.root.position.y = r.baseY + Math.sin(t * 1.8 + r.phase) * 0.03;
          r.leftArm.rotation.x = -0.5;
          r.rightArm.rotation.x = -0.5;
          r.visorMat.emissiveIntensity = 0.7;
          r.haloMat.opacity = 0.55 + Math.sin(t * 3.5) * 0.25;
        } else if (status === 'FAILED') {
          r.root.position.y = r.baseY;
          r.head.rotation.z = Math.sin(t * 10) * 0.07;
          r.visorMat.emissiveIntensity = 1.1;
          r.haloMat.opacity = 0.85 + Math.sin(t * 8) * 0.15;
        } else if (status === 'PAUSED') {
          r.root.position.y = r.baseY;
          r.head.rotation.set(0.15, 0, 0);
          r.visorMat.emissiveIntensity = 0.15;
          r.haloMat.opacity = 0.2;
        } else if (status === 'COMPLETED') {
          r.root.position.y = r.baseY + Math.sin(t * 1.6 + r.phase) * 0.035;
          r.head.rotation.set(0, 0, 0);
          r.visorMat.emissiveIntensity = 0.65;
          r.haloMat.opacity = 0.75;
        } else {
          // IDLE — gentle natural breathing
          r.root.position.y = r.baseY + Math.sin(t * 1.4 + r.phase) * 0.025;
          r.leftArm.rotation.x = -0.55;
          r.rightArm.rotation.x = -0.55;
          r.head.rotation.set(0, Math.sin(t * 0.6 + r.phase) * 0.06, 0);
          r.visorMat.emissiveIntensity = 0.35;
          r.haloMat.opacity = isSel ? 0.9 : 0.25;
          r.haloMesh.scale.setScalar(isSel ? 1.18 : 1.0);
          if (r.screenMat) r.screenMat.opacity = 0.55;
        }
      });

      // Animate glowing energy pulses along bridges ONLY when department has active backend work
      const deptMap = new Map(departmentsRef.current.map((d) => [d.departmentId, d]));
      for (const pulse of bridgePulses) {
        const dept = deptMap.get(pulse.deptId);
        const isActive = dept ? dept.activeAgents > 0 || ACTIVE_STATUSES.has(dept.status) : false;
        const mat = pulse.mesh.material as THREE.MeshBasicMaterial;
        if (isActive) {
          const progress = (t * 0.55 + pulse.phase) % 1;
          pulse.mesh.position.lerpVectors(pulse.start, pulse.end, progress);
          mat.opacity = 0.92;
        } else {
          mat.opacity = 0;
        }
      }

      renderer.render(scene, camera);

      // Project floating pill badges every 3 frames for smooth, zero-jank DOM overlays
      if (frameCount % 3 === 0) {
        const w = container.clientWidth || width;
        const h = container.clientHeight || height;
        const nextLabels: ProjectedLabel[] = departmentsRef.current.map((dept) => {
          const c = ISLAND_COORDS[dept.departmentId];
          const labelY = dept.departmentId === 'central_orbit' ? 3.2 : 2.35;
          tempVec.set(c.x, labelY, c.z).project(camera);
          const x = (tempVec.x * 0.5 + 0.5) * w;
          const y = (-tempVec.y * 0.5 + 0.5) * h;
          return {
            departmentId: dept.departmentId,
            name: dept.name,
            accentColor: dept.accentColor,
            status: dept.status,
            activeAgents: dept.activeAgents,
            totalAgents: dept.totalAgents,
            x,
            y,
            visible: tempVec.z < 1,
          };
        });
        setLabels(nextLabels);
      }
    };

    animate();

    return () => {
      cancelAnimationFrame(rafId);
      domEl.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      domEl.removeEventListener('wheel', onWheel);
      window.removeEventListener('resize', onResize);

      scene.traverse((obj) => {
        if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
        const mat = (obj as THREE.Mesh).material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      });
      renderer.dispose();
    };
  }, [force2D, webglFailed]);

  const show2D = force2D || webglFailed;

  return (
    <div className="aorb-stage-wrap">
      {connectionLost && (
        <div className="aorb-connection-banner" role="alert">
          CONNECTION LOST — Live SSE stream interrupted. Reconnecting to TNPSC Study Hub backend…
        </div>
      )}

      <div className="aorb-stage-toolbar">
        <div className="aorb-stage-hint">
          {show2D
            ? '2D Space Orbit Fallback Active · Click any Island or Agent'
            : hoveredName
              ? `Inspect: ${hoveredName}`
              : 'Drag to orbit · Scroll to zoom · Click any Floating Island or AI Robot'}
        </div>
        <div className="aorb-stage-actions">
          {!show2D && (
            <button type="button" className="aorb-mini-btn" onClick={handleResetView}>
              Reset Orbit
            </button>
          )}
          <button
            type="button"
            className="aorb-mini-btn"
            onClick={() => setForce2D((prev) => !prev)}
            title="Switch between WebGL 3D Space Orbit and Low-Resource 2D Mode"
          >
            {show2D ? 'Switch to 3D WebGL' : '2D Lite Mode'}
          </button>
        </div>
      </div>

      {!show2D ? (
        <div className="aorb-webgl-container">
          <div ref={mountRef} className="aorb-webgl-mount" />
          {/* Floating Glassmorphic Island Pill Badges (projected from 3D coordinates) */}
          <div className="aorb-label-overlay">
            {labels.map(
              (lbl) =>
                lbl.visible && (
                  <button
                    key={lbl.departmentId}
                    type="button"
                    className={`aorb-island-pill ${selectedDepartmentId === lbl.departmentId ? 'selected' : ''} ${
                      lbl.departmentId === 'central_orbit' ? 'central' : ''
                    }`}
                    style={{
                      left: `${lbl.x}px`,
                      top: `${lbl.y}px`,
                      borderColor: `${lbl.accentColor}88`,
                      boxShadow: `0 0 18px ${lbl.accentColor}33`,
                    }}
                    onClick={() => onSelectDepartment(lbl.departmentId)}
                  >
                    <span
                      className={`aorb-pill-dot ${ACTIVE_STATUSES.has(lbl.status) ? 'pulse' : ''}`}
                      style={{ backgroundColor: lbl.accentColor }}
                    />
                    <span className="aorb-pill-name">{lbl.name}</span>
                    <span className="aorb-pill-count">
                      {lbl.activeAgents}/{lbl.totalAgents}
                    </span>
                  </button>
                )
            )}
          </div>
        </div>
      ) : (
        /* Low-Resource / Non-WebGL 2D Space Orbit Fallback */
        <div className="aorb-fallback-grid">
          {departments.map((dept) => {
            const deptAgents = agents.filter((a) => a.departmentId === dept.departmentId);
            return (
              <div
                key={dept.departmentId}
                className={`aorb-fallback-island ${dept.departmentId === 'central_orbit' ? 'central' : ''} ${
                  selectedDepartmentId === dept.departmentId ? 'selected' : ''
                }`}
                style={{ borderColor: `${dept.accentColor}77` }}
                onClick={() => onSelectDepartment(dept.departmentId)}
              >
                <div className="aorb-fallback-head">
                  <span className="aorb-pill-dot" style={{ backgroundColor: dept.accentColor }} />
                  <strong>{dept.name}</strong>
                  <span className={`aorb-status-chip st-${dept.status.toLowerCase()}`}>{dept.status}</span>
                </div>
                <div className="aorb-fallback-agents">
                  {deptAgents.map((ag) => (
                    <button
                      key={ag.agentId}
                      type="button"
                      className={`aorb-fallback-robot ${selectedAgentId === ag.agentId ? 'selected' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectAgent(ag.agentId);
                      }}
                    >
                      <span className="aorb-robot-code">{ag.code}</span>
                      <span className="aorb-robot-name">{ag.displayName}</span>
                      <span className={`aorb-status-chip st-${ag.status.toLowerCase()}`}>{ag.status}</span>
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

function coordsHash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export default ThreeAspirantOrbitScene;
