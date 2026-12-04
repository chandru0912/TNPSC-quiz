import React, { useEffect, useRef, useState, useCallback } from 'react';
import * as THREE from 'three';
import {
  createLiveCodingMonitorTexture,
  type LiveCodingMonitorHandle,
} from './orbitMonitorCodeEngine';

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
  | 'QUEUED'
  | 'WORKING'
  | 'VERIFYING'
  | 'PROCESSING'
  | 'STAGING'
  | 'WAITING_FOR_APPROVAL'
  | 'PUBLISHING'
  | 'COMPLETED'
  | 'FAILED'
  | 'PAUSED'
  | 'CANCEL_REQUESTED'
  | 'CANCELLED'
  | 'BLOCKED'
  | 'TIMED_OUT';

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

// Exact calibrated 3D world geometry matched to /assets/tnpsc-exact-office-room.jpg (1376x768)
const OFFICE_BG_ASPECT = 1376 / 768;
const OFFICE_RING_CENTER_U = 0.5168; // Shared horizontal center of ceiling ring & floor neon ring
const BASE_CAMERA_FOV = 45;
const CAMERA_POS_Y = 5.15;
const CAMERA_POS_Z = 21.8;
const CAMERA_LOOK_Y = 2.4;
const FLOOR_RING_RADIUS = 12.0;
const CEILING_RING_Y = 7.77;
const DEPT_ORBIT_RADIUS = 8.1; // Circular orbit path for the 4 department tables inside the floor ring
const ORBIT_ANGULAR_SPEED = 0.14; // Smooth continuous 360° rotation speed (rad/s)

// Evenly spaced 90° orbital coordinates around the exact floor ring center (0, 0, 0)
const ISLAND_COORDS: Record<OrbitDepartmentId, { x: number; z: number; hex: number }> = {
  central_orbit: { x: 0, z: 0, hex: 0x00d9ff },
  dept_question_bank: {
    x: Math.cos((-3 * Math.PI) / 4) * DEPT_ORBIT_RADIUS,
    z: Math.sin((-3 * Math.PI) / 4) * DEPT_ORBIT_RADIUS,
    hex: 0xf59e0b,
  },
  dept_study_notes: {
    x: Math.cos(-Math.PI / 4) * DEPT_ORBIT_RADIUS,
    z: Math.sin(-Math.PI / 4) * DEPT_ORBIT_RADIUS,
    hex: 0x22d3ee,
  },
  dept_mock_tests: {
    x: Math.cos((3 * Math.PI) / 4) * DEPT_ORBIT_RADIUS,
    z: Math.sin((3 * Math.PI) / 4) * DEPT_ORBIT_RADIUS,
    hex: 0x865bff,
  },
  dept_previous_papers: {
    x: Math.cos(Math.PI / 4) * DEPT_ORBIT_RADIUS,
    z: Math.sin(Math.PI / 4) * DEPT_ORBIT_RADIUS,
    hex: 0x34d399,
  },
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
      return 0x00d9ff;
    case 'VERIFYING':
      return 0xa78bfa;
    case 'STAGING':
    case 'WAITING_FOR_APPROVAL':
      return 0xf59e0b;
    case 'PUBLISHING':
    case 'COMPLETED':
      return 0x10b981;
    case 'FAILED':
    case 'TIMED_OUT':
      return 0xef4444;
    case 'CANCEL_REQUESTED':
    case 'CANCELLED':
      return 0xf97316;
    case 'PAUSED':
    case 'BLOCKED':
    case 'QUEUED':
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
  const [autoRotate, setAutoRotate] = useState(true);
  const [hoveredName, setHoveredName] = useState<string | null>(null);
  const labelElsRef = useRef<Map<OrbitDepartmentId, HTMLButtonElement>>(new Map());

  const departmentsRef = useRef(departments);
  const agentsRef = useRef(agents);
  const selectedDeptRef = useRef(selectedDepartmentId);
  const selectedAgentRef = useRef(selectedAgentId);
  const onSelectDeptRef = useRef(onSelectDepartment);
  const onSelectAgentRef = useRef(onSelectAgent);
  const autoRotateRef = useRef(autoRotate);

  departmentsRef.current = departments;
  agentsRef.current = agents;
  selectedDeptRef.current = selectedDepartmentId;
  selectedAgentRef.current = selectedAgentId;
  onSelectDeptRef.current = onSelectDepartment;
  onSelectAgentRef.current = onSelectAgent;
  autoRotateRef.current = autoRotate;

  const agentsStructureKey = agents.map((a) => a.agentId).join(',');
  const resetOrbitRef = useRef<(() => void) | null>(null);

  const handleResetView = useCallback(() => {
    resetOrbitRef.current?.();
  }, []);

  useEffect(() => {
    if (force2D || webglFailed) return;
    const container = mountRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglFailed(true);
      return;
    }

    const width = container.clientWidth || 960;
    const height = container.clientHeight || 560;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.setClearColor(0x000000, 0); // Transparent canvas so exact reference office room shines at 100% clarity
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.18;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = null;

    // Camera locked to the exact perspective of /assets/tnpsc-exact-office-room.jpg
    // Keeps the background static and guarantees ceiling ring, vertical tube, and floor ring stay pixel-aligned
    const camera = new THREE.PerspectiveCamera(BASE_CAMERA_FOV, width / Math.max(1, height), 0.1, 140);
    camera.position.set(0, CAMERA_POS_Y, CAMERA_POS_Z);
    camera.lookAt(0, CAMERA_LOOK_Y, 0);

    const syncCameraToOfficeBackdrop = (w: number, h: number) => {
      const safeW = Math.max(1, w);
      const safeH = Math.max(1, h);
      const aspect = safeW / safeH;
      const baseHalfTan = Math.tan(THREE.MathUtils.degToRad(BASE_CAMERA_FOV * 0.5));
      let effFov = BASE_CAMERA_FOV;
      let offsetPx = 0;

      if (aspect >= OFFICE_BG_ASPECT) {
        // object-fit: cover fits image width, cropping top & bottom
        const visibleFracY = OFFICE_BG_ASPECT / aspect;
        effFov = THREE.MathUtils.radToDeg(2 * Math.atan(baseHalfTan * visibleFracY));
        offsetPx = (OFFICE_RING_CENTER_U - 0.5) * safeW;
      } else {
        // object-fit: cover fits image height, cropping left & right
        effFov = BASE_CAMERA_FOV;
        const renderedImgWidth = safeH * OFFICE_BG_ASPECT;
        offsetPx = (OFFICE_RING_CENTER_U - 0.5) * renderedImgWidth;
      }

      camera.fov = effFov;
      camera.aspect = aspect;
      camera.setViewOffset(safeW, safeH, -offsetPx, 0, safeW, safeH);
      camera.updateProjectionMatrix();
    };

    syncCameraToOfficeBackdrop(width, height);

    let orbitAngle = 0;
    let targetOrbitAngle = 0;
    let runnerTime = 0;

    resetOrbitRef.current = () => {
      targetOrbitAngle = 0;
      orbitAngle = 0;
      runnerTime = 0;
    };

    // =========================================================================
    // 1. BALANCED ARCHITECTURAL LIGHTING SYSTEM (Crisp & bright, NO heavy dark blur!)
    // =========================================================================
    scene.add(new THREE.AmbientLight(0xb8d4ff, 1.05));
    scene.add(new THREE.HemisphereLight(0xdbeafe, 0x172554, 0.85));

    const keyLight = new THREE.DirectionalLight(0xf0f9ff, 1.3);
    keyLight.position.set(8, 10, 10);
    scene.add(keyLight);

    const centralBeamLight = new THREE.PointLight(0x00d9ff, 5.2, 34);
    centralBeamLight.position.set(0, 5.5, 0);
    scene.add(centralBeamLight);

    const warmCeilingLight = new THREE.PointLight(0xffe4b5, 2.8, 28);
    warmCeilingLight.position.set(0, 9.8, 0);
    scene.add(warmCeilingLight);

    const accentLeft = new THREE.PointLight(0x3285ff, 2.4, 30);
    accentLeft.position.set(-14, 6, -12);
    scene.add(accentLeft);

    const accentRight = new THREE.PointLight(0x865bff, 2.2, 30);
    accentRight.position.set(14, 6, 12);
    scene.add(accentRight);

    const disposableTextures: THREE.Texture[] = [];

    // Subtle floating holographic data motes inside the office hall
    const moteCount = 120;
    const motePos = new Float32Array(moteCount * 3);
    for (let i = 0; i < moteCount; i++) {
      const r = 2.5 + Math.random() * 11;
      const t = Math.random() * Math.PI * 2;
      motePos[i * 3] = Math.cos(t) * r;
      motePos[i * 3 + 1] = 0.6 + Math.random() * 7.8;
      motePos[i * 3 + 2] = Math.sin(t) * r;
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
    const moteField = new THREE.Points(
      moteGeo,
      new THREE.PointsMaterial({ color: 0x7dd3fc, size: 0.09, transparent: true, opacity: 0.5 })
    );
    scene.add(moteField);

    // =========================================================================
    // 3. CENTRAL ORBIT HEADQUARTERS & 4 DEPARTMENT ISLANDS (Shared Origin 0,0,0)
    // =========================================================================
    const clickables: THREE.Object3D[] = [];
    const islandGroups = new Map<OrbitDepartmentId, { group: THREE.Group; rim: THREE.Mesh; baseY: number }>();
    const bridgePulses: Array<{
      deptId: OrbitDepartmentId;
      mesh: THREE.Mesh;
      start: THREE.Vector3;
      end: THREE.Vector3;
      phase: number;
    }> = [];
    const liveMonitors: LiveCodingMonitorHandle[] = [];
    const monitorParticleFields: Array<{ points: THREE.Points; phase: number; baseY: number }> = [];

    // Shared soft cyan/blue radial holographic halo texture reused across all 21 glass displays
    const backlightCanvas = document.createElement('canvas');
    backlightCanvas.width = 64;
    backlightCanvas.height = 64;
    const bCtx = backlightCanvas.getContext('2d');
    if (bCtx) {
      const grad = bCtx.createRadialGradient(32, 32, 4, 32, 32, 32);
      grad.addColorStop(0, 'rgba(56, 189, 248, 0.34)');
      grad.addColorStop(0.55, 'rgba(37, 99, 235, 0.14)');
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      bCtx.fillStyle = grad;
      bCtx.fillRect(0, 0, 64, 64);
    }
    const sharedBacklightTex = new THREE.CanvasTexture(backlightCanvas);
    disposableTextures.push(sharedBacklightTex);

    const buildAgentMonitor = (
      deptId: OrbitDepartmentId,
      agentIndex: number,
      accentHex: number,
      width: number,
      height: number,
      deskTopY: number,
      posX: number,
      posZ: number
    ) => {
      const group = new THREE.Group();
      const hoverGap = 0.065;
      const centerY = deskTopY + hoverGap + height / 2;
      group.position.set(posX, centerY, posZ);

      // Slim translucent holographic emitter bar resting cleanly on the desk surface
      const emitterBar = new THREE.Mesh(
        new THREE.BoxGeometry(width * 0.62, 0.02, 0.055),
        new THREE.MeshBasicMaterial({
          color: accentHex,
          transparent: true,
          opacity: 0.55,
        })
      );
      emitterBar.position.set(0, -height / 2 - hoverGap + 0.01, 0);
      group.add(emitterBar);

      // Thin glowing neon holographic border outline (ZERO opaque black box!)
      const edgeGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(width, height, 0.01));
      const edgeMat = new THREE.LineBasicMaterial({
        color: accentHex,
        transparent: true,
        opacity: 0.88,
      });
      const neonEdges = new THREE.LineSegments(edgeGeo, edgeMat);
      group.add(neonEdges);

      // Transparent holographic glass display (85-95% transparent; office & agents remain visible through it)
      const monitorHandle = createLiveCodingMonitorTexture(deptId, agentIndex, accentHex);
      liveMonitors.push(monitorHandle);
      disposableTextures.push(monitorHandle.texture);

      const screenMat = new THREE.MeshStandardMaterial({
        map: monitorHandle.texture,
        emissiveMap: monitorHandle.texture,
        emissive: 0xffffff,
        emissiveIntensity: 1.05,
        transparent: true,
        opacity: 0.96,
        depthWrite: false,
        roughness: 0.12,
        metalness: 0.18,
        side: THREE.DoubleSide,
      });

      const glassPanel = new THREE.Mesh(new THREE.PlaneGeometry(width, height), screenMat);
      glassPanel.renderOrder = 3;
      group.add(glassPanel);

      // Subtle cyan/electric-blue holographic ambient glow halo behind the glass
      const backlightMat = new THREE.MeshBasicMaterial({
        map: sharedBacklightTex,
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const backlight = new THREE.Mesh(
        new THREE.PlaneGeometry(width * 1.24, height * 1.32),
        backlightMat
      );
      backlight.position.z = -0.006;
      group.add(backlight);

      // Small animated holographic data particles drifting around the glass display
      const pCount = 8;
      const pPositions = new Float32Array(pCount * 3);
      for (let i = 0; i < pCount; i++) {
        pPositions[i * 3] = (Math.random() - 0.5) * width * 1.22;
        pPositions[i * 3 + 1] = (Math.random() - 0.5) * height * 1.22;
        pPositions[i * 3 + 2] = (Math.random() - 0.5) * 0.12;
      }
      const pGeo = new THREE.BufferGeometry();
      pGeo.setAttribute('position', new THREE.BufferAttribute(pPositions, 3));
      const pMat = new THREE.PointsMaterial({
        color: accentHex,
        size: 0.032,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const pField = new THREE.Points(pGeo, pMat);
      group.add(pField);
      monitorParticleFields.push({
        points: pField,
        phase: agentIndex * 1.7 + deptId.length * 0.9,
        baseY: 0,
      });

      return { group, screenMat };
    };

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
        screenMat: THREE.MeshStandardMaterial | null;
        baseY: number;
        phase: number;
      }
    >();

    const buildRobot = (
      agentId: OrbitAgentId,
      deptId: OrbitDepartmentId,
      displayName: string,
      colorHex: number,
      pos: THREE.Vector3,
      rotY: number,
      screenMat: THREE.MeshStandardMaterial | null,
      scale = 1
    ) => {
      const root = new THREE.Group();
      root.position.copy(pos);
      root.rotation.y = rotY;
      root.scale.setScalar(scale);

      const bodyMat = new THREE.MeshStandardMaterial({
        color: colorHex,
        roughness: 0.28,
        metalness: 0.35,
      });
      const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.26, 0.42, 16), bodyMat);
      torso.position.y = 0.3;
      torso.userData = { type: 'agent', agentId, departmentId: deptId, label: displayName };
      root.add(torso);
      clickables.push(torso);

      const head = new THREE.Group();
      head.position.y = 0.72;
      const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.3, 20, 16), bodyMat);
      helmet.scale.set(1.06, 0.94, 0.98);
      helmet.userData = { type: 'agent', agentId, departmentId: deptId, label: displayName };
      head.add(helmet);
      clickables.push(helmet);

      const visorMat = new THREE.MeshStandardMaterial({
        color: 0x060c1a,
        emissive: 0x00d9ff,
        emissiveIntensity: 0.55,
        roughness: 0.14,
        metalness: 0.85,
      });
      const visor = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.16, 0.16), visorMat);
      visor.position.set(0, -0.02, 0.22);
      head.add(visor);

      const eyeMat = new THREE.MeshBasicMaterial({ color: 0xe0f2fe });
      const leftEye = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 8), eyeMat);
      leftEye.position.set(-0.085, -0.02, 0.305);
      const rightEye = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 8), eyeMat);
      rightEye.position.set(0.085, -0.02, 0.305);
      head.add(leftEye, rightEye);

      root.add(head);

      const armGeo = new THREE.CapsuleGeometry(0.06, 0.17, 6, 10);
      const leftArm = new THREE.Mesh(armGeo, bodyMat);
      leftArm.position.set(-0.29, 0.35, 0.08);
      leftArm.rotation.x = -0.6;
      const rightArm = new THREE.Mesh(armGeo, bodyMat);
      rightArm.position.set(0.29, 0.35, 0.08);
      rightArm.rotation.x = -0.6;
      root.add(leftArm, rightArm);

      const haloMat = new THREE.MeshBasicMaterial({
        color: 0x00d9ff,
        transparent: true,
        opacity: 0.38,
        side: THREE.DoubleSide,
      });
      const haloMesh = new THREE.Mesh(new THREE.RingGeometry(0.32, 0.4, 24), haloMat);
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

    // 3A. CENTRAL HEXAGON HQ (Aligned concentrically at 0, 0, 0 with CeilingRing & FloorRing)
    const centralGroup = new THREE.Group();
    const hexShape = createHexagonShape(3.55);
    const hexGeo = new THREE.ExtrudeGeometry(hexShape, {
      depth: 0.46,
      bevelEnabled: true,
      bevelThickness: 0.08,
      bevelSize: 0.08,
      bevelSegments: 3,
    });
    hexGeo.rotateX(Math.PI / 2);
    const hexDeck = new THREE.Mesh(
      hexGeo,
      new THREE.MeshStandardMaterial({ color: 0x0d182e, roughness: 0.38, metalness: 0.62 })
    );
    hexDeck.position.y = 0.24;
    hexDeck.userData = { type: 'department', departmentId: 'central_orbit', label: 'TNPSC ASPIRANT ORBIT' };
    centralGroup.add(hexDeck);
    clickables.push(hexDeck);

    const hexRimGeo = new THREE.RingGeometry(3.48, 3.68, 6);
    hexRimGeo.rotateX(-Math.PI / 2);
    hexRimGeo.rotateY(Math.PI / 6);
    const hexRim = new THREE.Mesh(
      hexRimGeo,
      new THREE.MeshBasicMaterial({ color: 0x00d9ff, transparent: true, opacity: 0.92, side: THREE.DoubleSide })
    );
    hexRim.position.y = 0.28;
    centralGroup.add(hexRim);

    // Central Energy Beam rises vertically from Hexagon Deck (y=0.28) straight through the exact center of the ceiling ring (0, CEILING_RING_Y, 0)
    const beamBottomY = 0.28;
    const beamTopY = CEILING_RING_Y + 0.08;
    const beamHeight = beamTopY - beamBottomY;
    const beamOuterMat = new THREE.MeshBasicMaterial({
      color: 0x00d9ff,
      transparent: true,
      opacity: 0.3,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const beamOuter = new THREE.Mesh(
      new THREE.CylinderGeometry(0.46, 0.54, beamHeight, 28, 1, true),
      beamOuterMat
    );
    beamOuter.position.set(0, beamBottomY + beamHeight / 2, 0);
    centralGroup.add(beamOuter);

    const beamCoreMat = new THREE.MeshBasicMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const beamCore = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.22, beamHeight, 18, 1, true),
      beamCoreMat
    );
    beamCore.position.set(0, beamBottomY + beamHeight / 2, 0);
    centralGroup.add(beamCore);

    // Subtle ceiling connection anchor ring at the exact world-space center of the ceiling circular ring
    const ceilingAnchorRing = new THREE.Mesh(
      new THREE.RingGeometry(0.44, 0.7, 32),
      new THREE.MeshBasicMaterial({
        color: 0x7dd3fc,
        transparent: true,
        opacity: 0.52,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    ceilingAnchorRing.rotation.x = Math.PI / 2;
    ceilingAnchorRing.position.set(0, CEILING_RING_Y, 0);
    centralGroup.add(ceilingAnchorRing);

    // Concentric Base Rings on Central Hexagon Deck
    const ring1 = new THREE.Mesh(
      new THREE.RingGeometry(0.62, 0.85, 32),
      new THREE.MeshBasicMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
    );
    ring1.rotation.x = -Math.PI / 2;
    ring1.position.set(0, 0.29, 0);
    const ring2 = new THREE.Mesh(
      new THREE.RingGeometry(1.12, 1.24, 32),
      new THREE.MeshBasicMaterial({ color: 0x00d9ff, transparent: true, opacity: 0.55, side: THREE.DoubleSide })
    );
    ring2.rotation.x = -Math.PI / 2;
    ring2.position.set(0, 0.29, 0);
    centralGroup.add(ring1, ring2);

    // Central Command Desk + Orbit Head Robot positioned cleanly in front of the beam
    const centralDesk = new THREE.Mesh(
      new THREE.BoxGeometry(1.55, 0.38, 0.62),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.38, metalness: 0.6 })
    );
    centralDesk.position.set(0, 0.45, 1.85);
    centralGroup.add(centralDesk);

    // Transparent Holographic Glass Central Command Display (+16% enlarged, zero black fill)
    const { group: centralMonitor, screenMat: centralScreenMat } = buildAgentMonitor(
      'central_orbit',
      0,
      0x00d9ff,
      1.56,
      0.54,
      0.64,
      0,
      1.85
    );
    centralGroup.add(centralMonitor);

    const orbitHeadRobot = buildRobot(
      'orbit_head',
      'central_orbit',
      'TNPSC Aspirant Orbit Head',
      0x865bff,
      new THREE.Vector3(0, 0.26, 1.22),
      0,
      centralScreenMat,
      1.15
    );
    centralGroup.add(orbitHeadRobot);

    // 3A-2. STATIONARY NEON FLOOR RING — TWO GOLDEN-YELLOW RUNNING-LIGHT SEGMENTS
    // Preserves the static cyan floor ring in the office backdrop; only the two moving trails are golden yellow.
    const floorRingUniforms = {
      uTime: { value: 0 },
    };
    const floorRingGeo = new THREE.RingGeometry(
      FLOOR_RING_RADIUS - 0.24,
      FLOOR_RING_RADIUS + 0.24,
      128
    );
    const floorRingMat = new THREE.ShaderMaterial({
      uniforms: floorRingUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      vertexShader: `
        varying vec2 vLocalPos;
        void main() {
          vLocalPos = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        varying vec2 vLocalPos;
        void main() {
          float r = length(vLocalPos);
          float distFromCenter = abs(r - ${FLOOR_RING_RADIUS.toFixed(1)});
          // Crisp luminous inner core + soft golden bloom halo matching the office ceiling lights
          float coreBand = 1.0 - smoothstep(0.03, 0.11, distFromCenter);
          float bloomHalo = 1.0 - smoothstep(0.04, 0.24, distFromCenter);
          float angle = atan(vLocalPos.y, vLocalPos.x);

          // Two clearly visible golden-yellow light-trail segments 180° apart moving in the same direction
          float a1 = mod(angle - uTime * 0.85, 6.2831853);
          float a2 = mod(angle - uTime * 0.85 + 3.14159265, 6.2831853);

          float trail1 = exp(-a1 * 2.15) * smoothstep(0.0, 0.055, a1);
          float trail2 = exp(-a2 * 2.15) * smoothstep(0.0, 0.055, a2);
          float intensity = clamp(trail1 + trail2, 0.0, 1.0);

          // Warm golden-yellow palette matched to the office ceiling lights
          vec3 coreGold = vec3(1.0, 0.94, 0.68);   // Bright warm incandescent gold head
          vec3 bodyGold = vec3(1.0, 0.78, 0.18);   // Rich golden yellow
          vec3 tailAmber = vec3(0.92, 0.54, 0.06); // Warm amber-gold bloom tail

          vec3 col = mix(tailAmber, bodyGold, smoothstep(0.08, 0.65, intensity));
          col = mix(col, coreGold, coreBand * pow(intensity, 1.6));

          float alpha = clamp(coreBand * intensity * 0.96 + bloomHalo * intensity * 0.45, 0.0, 0.98);
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    const floorNeonRunner = new THREE.Mesh(floorRingGeo, floorRingMat);
    floorNeonRunner.rotation.x = -Math.PI / 2;
    floorNeonRunner.position.set(0, 0.035, 0);
    scene.add(floorNeonRunner);

    // 3B. UNIFIED 360° ORBIT PIVOT CONTAINING ALL FIVE PLATFORMS (Central Orbit + 4 Departments)
    const unifiedOrbitGroup = new THREE.Group();
    unifiedOrbitGroup.position.set(0, 0, 0);
    scene.add(unifiedOrbitGroup);

    // Attach Central TNPSC Aspirant Orbit platform into the common 5-platform rotation pivot
    // (Vertical tube at x=0, z=0 stays coaxial with the ceiling ring during 360° rotation)
    unifiedOrbitGroup.add(centralGroup);
    islandGroups.set('central_orbit', { group: centralGroup, rim: hexRim, baseY: 0 });

    const deptIds: OrbitDepartmentId[] = [
      'dept_question_bank',
      'dept_study_notes',
      'dept_mock_tests',
      'dept_previous_papers',
    ];

    const robotPalette: Record<OrbitDepartmentId, number[]> = {
      central_orbit: [0x865bff],
      dept_question_bank: [0xf97316, 0xfacc15, 0x818cf8, 0xfb923c, 0x38bdf8],
      dept_study_notes: [0x22d3ee, 0xf472b6, 0x38bdf8, 0x2dd4bf, 0xa78bfa],
      dept_mock_tests: [0x60a5fa, 0xfbbf24, 0x865bff, 0x34d399, 0xc084fc],
      dept_previous_papers: [0x34d399, 0x94a3b8, 0x2dd4bf, 0xa3e635, 0x38bdf8],
    };

    const deptAgentSlots: Array<{ x: number; z: number; rotY: number }> = [
      { x: -1.45, z: -0.78, rotY: 0.2 },
      { x: 0, z: -0.95, rotY: 0 },
      { x: 1.45, z: -0.78, rotY: -0.2 },
      { x: -0.82, z: 0.9, rotY: 0.35 },
      { x: 0.82, z: 0.9, rotY: -0.35 },
    ];

    for (const deptId of deptIds) {
      const coords = ISLAND_COORDS[deptId];
      const deptGroup = new THREE.Group();
      deptGroup.position.set(coords.x, 0, coords.z);

      const sqShape = createRoundedSquareShape(4.85, 0.65);
      const sqGeo = new THREE.ExtrudeGeometry(sqShape, {
        depth: 0.38,
        bevelEnabled: true,
        bevelThickness: 0.07,
        bevelSize: 0.07,
        bevelSegments: 3,
      });
      sqGeo.rotateX(Math.PI / 2);
      const deck = new THREE.Mesh(
        sqGeo,
        new THREE.MeshStandardMaterial({ color: 0x0e192f, roughness: 0.42, metalness: 0.58 })
      );
      deck.position.y = 0.22;
      deck.userData = { type: 'department', departmentId: deptId, label: deptId };
      deptGroup.add(deck);
      clickables.push(deck);

      // Glowing Neon Perimeter Tube
      const rimPoints = sqShape.getPoints(36).map((p) => new THREE.Vector3(p.x, 0.26, p.y));
      const rimCurve = new THREE.CatmullRomCurve3(rimPoints, true);
      const rimMesh = new THREE.Mesh(
        new THREE.TubeGeometry(rimCurve, 72, 0.06, 8, true),
        new THREE.MeshBasicMaterial({ color: coords.hex, transparent: true, opacity: 0.9 })
      );
      deptGroup.add(rimMesh);

      // Place 5 miniature AI robots & workstations on this island
      const deptAgents = agentsRef.current.filter((a) => a.departmentId === deptId);
      const colors = robotPalette[deptId];
      deptAgents.slice(0, 5).forEach((ag, idx) => {
        const slot = deptAgentSlots[idx];
        const desk = new THREE.Mesh(
          new THREE.BoxGeometry(0.92, 0.3, 0.4),
          new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.42, metalness: 0.58 })
        );
        desk.position.set(slot.x, 0.37, slot.z + 0.42);
        deptGroup.add(desk);

        // Transparent Holographic Glass Agent Display (+17% enlarged, department-specific live code)
        const { group: monitor, screenMat } = buildAgentMonitor(
          deptId,
          idx,
          coords.hex,
          0.7,
          0.4,
          0.52,
          slot.x,
          slot.z + 0.4
        );
        deptGroup.add(monitor);

        const robot = buildRobot(
          ag.agentId,
          deptId,
          `${ag.code} · ${ag.displayName}`,
          colors[idx % colors.length],
          new THREE.Vector3(slot.x, 0.23, slot.z),
          slot.rotY,
          screenMat,
          0.9
        );
        deptGroup.add(robot);
      });

      unifiedOrbitGroup.add(deptGroup);
      islandGroups.set(deptId, { group: deptGroup, rim: rimMesh, baseY: 0 });

      // 3C. GLOWING CONNECTING BRIDGE from Central HQ to this Island (attached to unifiedOrbitGroup)
      const startVec = new THREE.Vector3(0, 0.14, 0);
      const endVec = new THREE.Vector3(coords.x, 0.14, coords.z);
      const dir = new THREE.Vector3().subVectors(endVec, startVec);
      const fullLen = dir.length();
      const bridgeStart = startVec.clone().addScaledVector(dir.clone().normalize(), 3.4);
      const bridgeEnd = endVec.clone().addScaledVector(dir.clone().normalize(), -2.48);
      const bridgeLen = bridgeStart.distanceTo(bridgeEnd);

      const bridgeMid = new THREE.Vector3().addVectors(bridgeStart, bridgeEnd).multiplyScalar(0.5);
      const bridgeMesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.84, 0.1, bridgeLen),
        new THREE.MeshStandardMaterial({ color: 0x132038, roughness: 0.45, metalness: 0.62 })
      );
      bridgeMesh.position.copy(bridgeMid);
      bridgeMesh.lookAt(bridgeEnd);
      unifiedOrbitGroup.add(bridgeMesh);

      const dotCount = Math.max(4, Math.floor(fullLen / 1.35));
      for (let d = 1; d < dotCount; d++) {
        const t = d / dotCount;
        const p = new THREE.Vector3().lerpVectors(bridgeStart, bridgeEnd, t);
        const perp = new THREE.Vector3(-dir.z, 0, dir.x).normalize().multiplyScalar(0.35);
        const dotMat = new THREE.MeshBasicMaterial({ color: coords.hex, transparent: true, opacity: 0.78 });
        const d1 = new THREE.Mesh(new THREE.SphereGeometry(0.042, 6, 6), dotMat);
        d1.position.copy(p).add(perp);
        d1.position.y = 0.21;
        const d2 = new THREE.Mesh(new THREE.SphereGeometry(0.042, 6, 6), dotMat);
        d2.position.copy(p).sub(perp);
        d2.position.y = 0.21;
        unifiedOrbitGroup.add(d1, d2);
      }

      for (let pIdx = 0; pIdx < 2; pIdx++) {
        const orb = new THREE.Mesh(
          new THREE.SphereGeometry(0.15, 12, 12),
          new THREE.MeshBasicMaterial({ color: coords.hex, transparent: true, opacity: 0 })
        );
        orb.position.copy(bridgeStart);
        unifiedOrbitGroup.add(orb);
        bridgePulses.push({
          deptId,
          mesh: orb,
          start: bridgeStart.clone().setY(0.28),
          end: bridgeEnd.clone().setY(0.28),
          phase: pIdx * 0.5,
        });
      }
    }

    // =========================================================================
    // 4. TABLE-ONLY ORBIT INTERACTION (Camera & Background Remain Completely Static)
    // =========================================================================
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
        // Dragging rotates only the 4-table department orbit group around the central Y-axis
        targetOrbitAngle += dx * 0.0068;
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

    domEl.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);

    const onResize = () => {
      if (!container) return;
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w < 10 || h < 10) return;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      syncCameraToOfficeBackdrop(w, h);
      renderer.setSize(w, h, true);
      renderer.render(scene, camera);
    };
    window.addEventListener('resize', onResize);
    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => onResize()) : null;
    resizeObserver?.observe(container);

    let isSceneInViewport = true;
    const intersectionObserver =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              if (entries[0]) isSceneInViewport = entries[0].isIntersecting;
            },
            { threshold: 0.05 }
          )
        : null;
    intersectionObserver?.observe(container);

    // =========================================================================
    // 5. SYNCHRONIZED UNIFIED 360° ORBIT, GOLDEN FLOOR NEON & LIVE CODING LOOP
    // =========================================================================
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    const clock = new THREE.Clock();
    const tempVec = new THREE.Vector3();
    let monitorCursor = 0;

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(clock.getDelta(), 0.05);
      const t = clock.elapsedTime;

      // Pause expensive canvas redraws & WebGL work when tab is hidden or stage is scrolled off-screen
      if (document.hidden || !isSceneInViewport) {
        return;
      }

      // Smooth, continuous, linear 360° rotation of ALL FIVE platforms together around (0, 0, 0)
      if (autoRotateRef.current && !isDragging && !prefersReducedMotion) {
        targetOrbitAngle += dt * ORBIT_ANGULAR_SPEED;
        orbitAngle = targetOrbitAngle;
      } else {
        orbitAngle += (targetOrbitAngle - orbitAngle) * 0.14;
      }
      unifiedOrbitGroup.rotation.y = orbitAngle;

      // Two golden-yellow running-light segments along the stationary cyan floor ring
      // Animate continuously when Auto Rotate is ON; pause cleanly when Auto Rotate is OFF
      if (autoRotateRef.current && !prefersReducedMotion) {
        runnerTime += dt;
      }
      floorRingUniforms.uTime.value = runnerTime;

      // Throttled round-robin live coding monitor updates & gentle holographic data particle drift
      if (!prefersReducedMotion) {
        if (liveMonitors.length > 0) {
          const batchSize = Math.min(3, liveMonitors.length);
          for (let i = 0; i < batchSize; i++) {
            liveMonitors[monitorCursor].update(t);
            monitorCursor = (monitorCursor + 1) % liveMonitors.length;
          }
        }
        for (const pf of monitorParticleFields) {
          pf.points.position.y = pf.baseY + Math.sin(t * 1.4 + pf.phase) * 0.025;
        }
      }

      moteField.rotation.y = t * 0.03;

      // Central Energy Beam & Integrated Rings subtle pulse (tube stays strictly vertical & fixed)
      beamOuterMat.opacity = 0.25 + Math.sin(t * 2.4) * 0.06;
      beamCoreMat.opacity = 0.72 + Math.sin(t * 3.8) * 0.12;
      ring1.scale.setScalar(1 + Math.sin(t * 2.2) * 0.05);
      ring2.scale.setScalar(1 + Math.cos(t * 1.8) * 0.06);

      // Keep central HQ strictly fixed at y=0 (no vertical tube drift); subtle rim highlight on all islands
      islandGroups.forEach((entry, deptId) => {
        const offset = deptId === 'central_orbit' ? 0 : (coordsHash(deptId) % 5) * 0.7;
        entry.group.position.y = entry.baseY;
        const isSelected = selectedDeptRef.current === deptId;
        const mat = entry.rim.material as THREE.MeshBasicMaterial;
        mat.opacity = isSelected ? 1.0 : 0.78 + Math.sin(t * 1.8 + offset) * 0.12;
      });

      // Animate Robots STRICTLY by real backend status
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
          r.root.position.y = r.baseY + Math.abs(Math.sin(t * 5.2 + r.phase)) * 0.07;
          r.leftArm.rotation.x = -0.75 + Math.sin(t * 14 + r.phase) * 0.35;
          r.rightArm.rotation.x = -0.75 + Math.cos(t * 14 + r.phase) * 0.35;
          r.head.rotation.y = Math.sin(t * 3 + r.phase) * 0.14;
          r.visorMat.emissiveIntensity = 0.95;
          r.haloMat.opacity = 0.78 + Math.sin(t * 6) * 0.2;
          r.haloMesh.scale.setScalar(1.08 + Math.sin(t * 5) * 0.08);
          if (r.screenMat) r.screenMat.emissiveIntensity = 1.12;
        } else if (status === 'VERIFYING') {
          r.root.position.y = r.baseY + Math.sin(t * 2.5 + r.phase) * 0.04;
          r.head.rotation.x = Math.sin(t * 4.5 + r.phase) * 0.16;
          r.head.rotation.y = Math.cos(t * 2.8 + r.phase) * 0.25;
          r.visorMat.emissiveIntensity = 1.0;
          r.haloMat.opacity = 0.8;
        } else if (status === 'PUBLISHING') {
          r.root.position.y = r.baseY + Math.sin(t * 6 + r.phase) * 0.1;
          r.leftArm.rotation.x = -1.2;
          r.rightArm.rotation.x = -1.2;
          r.visorMat.emissiveIntensity = 1.1;
          r.haloMat.opacity = 0.9;
        } else if (status === 'WAITING_FOR_APPROVAL' || status === 'STAGING') {
          r.root.position.y = r.baseY + Math.sin(t * 1.8 + r.phase) * 0.03;
          r.leftArm.rotation.x = -0.5;
          r.rightArm.rotation.x = -0.5;
          r.visorMat.emissiveIntensity = 0.72;
          r.haloMat.opacity = 0.55 + Math.sin(t * 3.5) * 0.25;
        } else if (status === 'FAILED') {
          r.root.position.y = r.baseY;
          r.head.rotation.z = Math.sin(t * 10) * 0.07;
          r.visorMat.emissiveIntensity = 1.1;
          r.haloMat.opacity = 0.85 + Math.sin(t * 8) * 0.15;
        } else if (status === 'PAUSED') {
          r.root.position.y = r.baseY;
          r.head.rotation.set(0.15, 0, 0);
          r.visorMat.emissiveIntensity = 0.18;
          r.haloMat.opacity = 0.2;
        } else if (status === 'COMPLETED') {
          r.root.position.y = r.baseY + Math.sin(t * 1.6 + r.phase) * 0.03;
          r.head.rotation.set(0, 0, 0);
          r.visorMat.emissiveIntensity = 0.65;
          r.haloMat.opacity = 0.75;
        } else {
          r.root.position.y = r.baseY + Math.sin(t * 1.4 + r.phase) * 0.02;
          r.leftArm.rotation.x = -0.55;
          r.rightArm.rotation.x = -0.55;
          r.head.rotation.set(0, Math.sin(t * 0.6 + r.phase) * 0.06, 0);
          r.visorMat.emissiveIntensity = 0.38;
          r.haloMat.opacity = isSel ? 0.9 : 0.28;
          r.haloMesh.scale.setScalar(isSel ? 1.18 : 1.0);
          if (r.screenMat) r.screenMat.emissiveIntensity = 0.88;
        }
      });

      // Animate glowing energy pulses along bridges ONLY when department is actively working
      const deptMap = new Map(departmentsRef.current.map((d) => [d.departmentId, d]));
      for (const pulse of bridgePulses) {
        const dept = deptMap.get(pulse.deptId);
        const isActive = dept ? dept.activeAgents > 0 || ACTIVE_STATUSES.has(dept.status) : false;
        const mat = pulse.mesh.material as THREE.MeshBasicMaterial;
        if (isActive) {
          const progress = (t * 0.55 + pulse.phase) % 1;
          pulse.mesh.position.lerpVectors(pulse.start, pulse.end, progress);
          mat.opacity = 0.95;
        } else {
          mat.opacity = 0;
        }
      }

      renderer.render(scene, camera);

      // Project floating pill badges directly from each platform's live 3D world position every frame
      const w = container.clientWidth || width;
      const h = container.clientHeight || height;
      for (const dept of departmentsRef.current) {
        const el = labelElsRef.current.get(dept.departmentId);
        if (!el) continue;
        const entry = islandGroups.get(dept.departmentId);
        if (!entry) continue;
        entry.group.getWorldPosition(tempVec);
        tempVec.y += dept.departmentId === 'central_orbit' ? 2.85 : 2.15;
        tempVec.project(camera);
        const x = (tempVec.x * 0.5 + 0.5) * w;
        const y = (-tempVec.y * 0.5 + 0.5) * h;
        const visible = tempVec.z < 1 && x > -40 && x < w + 40 && y > -20 && y < h + 20;
        el.style.left = `${x.toFixed(1)}px`;
        el.style.top = `${y.toFixed(1)}px`;
        el.style.opacity = visible ? '1' : '0';
        el.style.pointerEvents = visible ? 'auto' : 'none';
      }
    };

    animate();

    return () => {
      cancelAnimationFrame(rafId);
      domEl.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('resize', onResize);
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();

      disposableTextures.forEach((tx) => tx.dispose());
      scene.traverse((obj) => {
        if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
        const mat = (obj as THREE.Mesh).material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      });
      renderer.dispose();
    };
  }, [force2D, webglFailed, agentsStructureKey]);

  const show2D = force2D || webglFailed;

  return (
    <div className="aorb-stage-wrap">
      {connectionLost && (
        <div className="aorb-connection-banner" role="alert">
          CONNECTION LOST — Live SSE stream interrupted. Reconnecting to TNPSC Study Hub backend…
        </div>
      )}

      {/* Floating Top-Right 360° Orbit Controls */}
      <div className="aorb-floating-controls">
        {!show2D && (
          <>
            <button
              type="button"
              className={`aorb-float-btn ${autoRotate ? 'active' : ''}`}
              onClick={() => setAutoRotate((prev) => !prev)}
              title="Toggle smooth 360° Auto-Rotation of the AI Operations Center"
            >
              {autoRotate ? '360° Auto Rotate: ON' : '360° Auto Rotate: OFF'}
            </button>
            <button
              type="button"
              className="aorb-float-btn"
              onClick={handleResetView}
              title="Reset 360° Camera & Orbit Framing (Drag to rotate · Scroll to zoom)"
            >
              Reset Orbit
            </button>
          </>
        )}
        <button
          type="button"
          className="aorb-float-btn"
          onClick={() => setForce2D((prev) => !prev)}
          title="Switch between 360° WebGL 3D Office and Low-Resource 2D Mode"
        >
          {show2D ? '3D WebGL' : '2D Lite Mode'}
        </button>
      </div>

      {/* Subtle Floating Hover Badge */}
      {!show2D && hoveredName && (
        <div className="aorb-floating-hover-chip" aria-live="polite">
          Inspect: {hoveredName}
        </div>
      )}

      {!show2D ? (
        <div className="aorb-webgl-container">
          {/* Exact Master Reference Office Room (ZERO dark blur overlay, 100% original clarity & branding) */}
          <img
            src="/assets/tnpsc-exact-office-room.jpg"
            alt="TNPSC Aspirant Orbit AI Operations Center"
            className="aorb-exact-office-bg"
            loading="eager"
            decoding="async"
          />
          <div ref={mountRef} className="aorb-webgl-mount" />
          {/* Projected Glassmorphic Island Pill Badges (stay crisp & anchored to rotating department platforms) */}
          <div className="aorb-label-overlay">
            {departments.map((dept) => (
              <button
                key={dept.departmentId}
                ref={(el) => {
                  if (el) labelElsRef.current.set(dept.departmentId, el);
                  else labelElsRef.current.delete(dept.departmentId);
                }}
                type="button"
                className={`aorb-island-pill ${selectedDepartmentId === dept.departmentId ? 'selected' : ''} ${
                  dept.departmentId === 'central_orbit' ? 'central' : ''
                }`}
                style={{
                  left: '50%',
                  top: '50%',
                  opacity: 0,
                  borderColor: `${dept.accentColor}99`,
                  boxShadow: `0 0 18px ${dept.accentColor}38`,
                }}
                onClick={() => onSelectDepartment(dept.departmentId)}
              >
                <span
                  className={`aorb-pill-dot ${ACTIVE_STATUSES.has(dept.status) ? 'pulse' : ''}`}
                  style={{ backgroundColor: dept.accentColor }}
                />
                <span className="aorb-pill-name">{dept.name}</span>
                <span className="aorb-pill-count">
                  {dept.activeAgents}/{dept.totalAgents}
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        /* Low-Resource / Non-WebGL 2D Fallback */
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
