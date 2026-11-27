import { Canvas, useFrame } from "@react-three/fiber";
import { Environment, Lightformer } from "@react-three/drei";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";

interface Door3DProps {
  /** Set true when a finger is verified. The door opens, then closes itself. */
  isOpen: boolean;
  /** How long the door stays open after verification (default 5000 ms). */
  autoCloseMs?: number;
  /** Called once the door has fully shut again (use it to reset isOpen to false). */
  onClosed?: () => void;
  height?: number;
  /** Shows a "Test open" button on the canvas. Defaults to on in dev, off in production builds. */
  showTestButton?: boolean;
}

/* ------------------------------------------------------------------ */
/* dimensions (scene units ≈ metres)                                   */
/* ------------------------------------------------------------------ */

const OW = 2.16; // opening width
const OH = 3.16; // opening height
const DW = 2.12; // door width
const DH = 3.1; // door height
const DOOR_Y = 0.02 + DH / 2;
const HINGE_X = -OW / 2 + 0.01;
const DOOR_Z = -0.13;
const MAX_SWING = 1.5; // ~86°
const HANDLE_X = DW - 0.115; // centre of the free-edge stile
const BRASS = "#d4a84b";

const LOCKED = new THREE.Color("#ef4444");
const UNLOCKED = new THREE.Color("#22c55e");

const prefersReducedMotion =
  typeof window !== "undefined" &&
  !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/* ------------------------------------------------------------------ */
/* procedural textures (no image files needed)                         */
/* ------------------------------------------------------------------ */

function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeWoodTexture(seed = 7) {
  const W = 512;
  const H = 768;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d")!;
  const r = rng(seed);

  const base = g.createLinearGradient(0, 0, W, 0);
  base.addColorStop(0, "#7a4a28");
  base.addColorStop(0.5, "#9c6739");
  base.addColorStop(1, "#80502b");
  g.fillStyle = base;
  g.fillRect(0, 0, W, H);

  // wavy vertical grain
  for (let i = 0; i < 260; i++) {
    const x0 = r() * W;
    const amp = 2 + r() * 10;
    const freq = 0.004 + r() * 0.012;
    const ph = r() * 6.28;
    g.strokeStyle =
      r() < 0.55
        ? `rgba(40,22,10,${0.05 + r() * 0.18})`
        : `rgba(195,135,85,${0.04 + r() * 0.1})`;
    g.lineWidth = 0.6 + r() * 2.2;
    g.beginPath();
    for (let y = 0; y <= H; y += 12) {
      const x =
        x0 + Math.sin(y * freq + ph) * amp + Math.sin(y * freq * 3.1 + ph * 2) * amp * 0.25;
      if (y === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
  }

  // a few knots
  for (let k = 0; k < 3; k++) {
    const kx = 60 + r() * (W - 120);
    const ky = 80 + r() * (H - 160);
    for (let ring = 7; ring > 0; ring--) {
      g.strokeStyle = `rgba(35,18,8,${0.07 + ring * 0.015})`;
      g.lineWidth = 1.2;
      g.beginPath();
      g.ellipse(kx, ky, ring * 3.2, ring * 7.5, 0, 0, Math.PI * 2);
      g.stroke();
    }
    g.fillStyle = "rgba(30,15,6,0.35)";
    g.beginPath();
    g.ellipse(kx, ky, 4, 9, 0, 0, Math.PI * 2);
    g.fill();
  }

  // pores
  for (let i = 0; i < 2500; i++) {
    g.fillStyle = `rgba(20,10,4,${r() * 0.12})`;
    g.fillRect(r() * W, r() * H, 1, 1 + r() * 3);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function makeGlowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.35, "rgba(255,255,255,0.35)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

function makeSignTexture() {
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 512;
  const g = c.getContext("2d")!;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.shadowColor = "#22c55e";
  g.shadowBlur = 40;
  g.fillStyle = "#f0fdf4";
  g.font = "700 150px system-ui, Segoe UI, Arial, sans-serif";
  g.fillText("WELCOME", 512, 210);
  g.shadowBlur = 20;
  g.fillStyle = "#bbf7d0";
  g.font = "500 52px system-ui, Segoe UI, Arial, sans-serif";
  g.fillText("Access granted", 512, 340);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function roundedRectShape(w: number, h: number, r: number) {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

/* ------------------------------------------------------------------ */
/* door panel layout                                                   */
/* ------------------------------------------------------------------ */

const PANEL_W = 0.71;
const PANEL_COLS = [0.585, 1.535];
const PANEL_ROWS = [
  { cy: 0.98, h: 0.7 },
  { cy: 0, h: 0.82 },
  { cy: -0.98, h: 0.7 },
];

/* ------------------------------------------------------------------ */
/* reusable bits                                                       */
/* ------------------------------------------------------------------ */

function Wall({
  x,
  y,
  w,
  h,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
}) {
  return (
    <mesh position={[x, y, -0.15]} castShadow receiveShadow>
      <boxGeometry args={[w, h, 0.3]} />
      <meshStandardMaterial color="#1e293b" roughness={0.92} />
    </mesh>
  );
}

function Trim({
  position,
  args,
}: {
  position: [number, number, number];
  args: [number, number, number];
}) {
  return (
    <mesh position={position} castShadow receiveShadow>
      <boxGeometry args={args} />
      <meshStandardMaterial color="#2b1d14" roughness={0.55} metalness={0.05} />
    </mesh>
  );
}

function Handle({
  leverRef,
  back = false,
}: {
  leverRef: React.RefObject<THREE.Group | null>;
  back?: boolean;
}) {
  const dir = back ? 1 : -1; // lever always points toward the hinge side
  const brass = (
    <meshStandardMaterial color={BRASS} metalness={1} roughness={0.25} envMapIntensity={1.3} />
  );
  return (
    <group
      position={[HANDLE_X, -0.12, back ? -0.05 : 0.05]}
      rotation={[0, back ? Math.PI : 0, 0]}
    >
      {/* rose */}
      <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, 0, 0.01]} castShadow>
        <cylinderGeometry args={[0.058, 0.064, 0.02, 40]} />
        {brass}
      </mesh>
      <group ref={leverRef} position={[0, 0, 0.02]}>
        {/* neck */}
        <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, 0, 0.03]} castShadow>
          <cylinderGeometry args={[0.015, 0.015, 0.06, 20]} />
          {brass}
        </mesh>
        {/* lever */}
        <mesh rotation={[0, 0, Math.PI / 2]} position={[dir * 0.09, 0, 0.06]} castShadow>
          <capsuleGeometry args={[0.017, 0.2, 6, 20]} />
          {brass}
        </mesh>
      </group>
    </group>
  );
}

/* ------------------------------------------------------------------ */
/* the whole scene                                                     */
/* ------------------------------------------------------------------ */

function Scene({
  isOpen,
  autoCloseMs,
  onClosed,
}: {
  isOpen: boolean;
  autoCloseMs: number;
  onClosed?: () => void;
}) {
  // refs animated every frame
  const rig = useRef<THREE.Group>(null);
  const doorRef = useRef<THREE.Group>(null);
  const leverFront = useRef<THREE.Group>(null);
  const leverBack = useRef<THREE.Group>(null);
  const shackle = useRef<THREE.Group>(null);
  const ringMat = useRef<THREE.MeshStandardMaterial>(null);
  const haloMat = useRef<THREE.MeshBasicMaterial>(null);
  const lockLight = useRef<THREE.PointLight>(null);
  const roomMat = useRef<THREE.MeshStandardMaterial>(null);
  const roomLight = useRef<THREE.PointLight>(null);
  const spill = useRef<THREE.SpotLight>(null);
  const spillMat = useRef<THREE.MeshBasicMaterial>(null);
  const hazeMat = useRef<THREE.MeshBasicMaterial>(null);
  const signMat = useRef<THREE.MeshBasicMaterial>(null);
  const ceilingMat = useRef<THREE.MeshBasicMaterial>(null);

  const onClosedRef = useRef(onClosed);
  useEffect(() => {
    onClosedRef.current = onClosed;
  }, [onClosed]);

  const sim = useRef({
    angle: 0,
    vel: 0,
    lock: 0,
    lever: 0,
    openedAt: 0,
    prevOpen: false,
    reached: false,
  });

  const workColor = useMemo(() => new THREE.Color(), []);

  /* textures, geometry and materials, built once */
  const assets = useMemo(() => {
    const wood = makeWoodTexture(7);
    const glow = makeGlowTexture();
    const sign = makeSignTexture();

    const slab = new THREE.MeshStandardMaterial({
      map: wood,
      bumpMap: wood,
      bumpScale: 0.6,
      roughness: 0.55,
      metalness: 0.05,
      envMapIntensity: 0.6,
    });

    const panelGeos = [0.7, 0.82].map(
      (h) =>
        new THREE.ExtrudeGeometry(roundedRectShape(PANEL_W - 0.03, h - 0.03, 0.03), {
          depth: 0.02,
          bevelEnabled: true,
          bevelThickness: 0.015,
          bevelSize: 0.015,
          bevelSegments: 3,
          curveSegments: 8,
        }),
    );

    // each panel gets the wood texture, offset so the grain looks continuous
    const panels = PANEL_ROWS.flatMap((row) =>
      PANEL_COLS.map((cx) => {
        const tex = wood.clone();
        tex.needsUpdate = true;
        tex.repeat.set(1 / DW, 1 / DH);
        tex.offset.set(cx / DW, (row.cy + DH / 2) / DH);
        const mat = new THREE.MeshStandardMaterial({
          map: tex,
          bumpMap: tex,
          bumpScale: 0.6,
          color: "#f0dbc3",
          roughness: 0.5,
          metalness: 0.05,
          envMapIntensity: 0.6,
        });
        return { cx, cy: row.cy, geo: row.h === 0.82 ? 1 : 0, mat, tex };
      }),
    );

    return { wood, glow, sign, slab, panelGeos, panels };
  }, []);

  useEffect(
    () => () => {
      assets.wood.dispose();
      assets.glow.dispose();
      assets.sign.dispose();
      assets.slab.dispose();
      assets.panelGeos.forEach((g) => g.dispose());
      assets.panels.forEach((p) => {
        p.tex.dispose();
        p.mat.dispose();
      });
    },
    [assets],
  );

  useFrame(({ clock, pointer }, delta) => {
    const dt = Math.min(delta, 0.05);
    const t = clock.getElapsedTime();
    const s = sim.current;

    /* --- state machine --- */
    if (isOpen && !s.prevOpen) s.openedAt = t;
    s.prevOpen = isOpen;
    const elapsed = isOpen ? t - s.openedAt : -1;
    const active = isOpen && elapsed < autoCloseMs / 1000; // verified window
    const swingTarget = active && elapsed > 0.3 ? 1 : 0; // lever first, then swing

    /* --- door physics: damped spring with a small rebound on the frame --- */
    const acc = 18 * (swingTarget - s.angle) - 7 * s.vel;
    s.vel += acc * dt;
    s.angle += s.vel * dt;
    if (s.angle < 0) {
      s.angle = 0;
      s.vel = s.vel < -0.4 ? -s.vel * 0.25 : 0;
    }
    if (s.angle > 1.05) {
      s.angle = 1.05;
      s.vel *= -0.2;
    }
    if (s.angle > 0.6) s.reached = true;
    if (s.reached && s.angle < 0.005 && swingTarget === 0) {
      s.reached = false;
      onClosedRef.current?.();
    }

    const lockGoal = active || s.angle > 0.04 ? 1 : 0; // red again once shut
    s.lock = THREE.MathUtils.damp(s.lock, lockGoal, 6, dt);
    const leverGoal = isOpen && elapsed >= 0.05 && elapsed < 0.55 ? 0.5 : 0;
    s.lever = THREE.MathUtils.damp(s.lever, leverGoal, 16, dt);
    const light = THREE.MathUtils.clamp(s.angle * 3, 0, 1);

    /* --- apply to the scene --- */
    // positive = swings inward, into the room (away from the camera)
    if (doorRef.current) doorRef.current.rotation.y = s.angle * MAX_SWING;
    if (leverFront.current) leverFront.current.rotation.z = s.lever;
    if (leverBack.current) leverBack.current.rotation.z = -s.lever;

    if (shackle.current) {
      shackle.current.position.y = 0.023 + s.lock * 0.03;
      shackle.current.rotation.y = s.lock * 1.2;
    }

    workColor.copy(LOCKED).lerp(UNLOCKED, s.lock);
    const pulse = prefersReducedMotion ? 0 : Math.sin(t * 2.4) * 0.45 * (1 - s.lock);
    if (ringMat.current) {
      ringMat.current.color.copy(workColor);
      ringMat.current.emissive.copy(workColor);
      ringMat.current.emissiveIntensity = 1.5 + pulse;
    }
    if (haloMat.current) {
      haloMat.current.color.copy(workColor);
      haloMat.current.opacity = 0.5 + pulse * 0.4;
    }
    if (lockLight.current) {
      lockLight.current.color.copy(workColor);
      lockLight.current.intensity = 1.4 + pulse;
    }

    if (roomMat.current) roomMat.current.emissiveIntensity = light * 1.3;
    if (roomLight.current) roomLight.current.intensity = light * 30;
    if (spill.current) spill.current.intensity = light * 90;
    if (spillMat.current) spillMat.current.opacity = light * 0.6;
    if (hazeMat.current) hazeMat.current.opacity = light * 0.35;
    if (signMat.current) signMat.current.opacity = light;
    if (ceilingMat.current) ceilingMat.current.opacity = light;

    if (rig.current && !prefersReducedMotion) {
      rig.current.rotation.y = THREE.MathUtils.damp(rig.current.rotation.y, pointer.x * 0.12, 4, dt);
    }
  });

  return (
    <>
      <ambientLight intensity={0.25} />
      <directionalLight
        position={[3, 5, 6]}
        intensity={1.7}
        color="#fff3e0"
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-7}
        shadow-camera-right={7}
        shadow-camera-top={7}
        shadow-camera-bottom={-7}
        shadow-camera-near={0.5}
        shadow-camera-far={20}
        shadow-bias={-0.0004}
        shadow-normalBias={0.02}
      />
      <Environment resolution={256}>
        <Lightformer form="rect" intensity={2.5} position={[0, 6, 2]} rotation-x={Math.PI / 2} scale={[12, 4, 1]} />
        <Lightformer form="rect" intensity={1.6} position={[-5, 2, 4]} rotation-y={Math.PI / 3} scale={[4, 5, 1]} />
        <Lightformer form="rect" intensity={1.2} color="#ffd9a8" position={[5, 1.5, 3]} rotation-y={-Math.PI / 3} scale={[3, 4, 1]} />
      </Environment>

      <group ref={rig}>
        {/* floor in front of the wall */}
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 5.85]} receiveShadow>
          <planeGeometry args={[30, 12.3]} />
          <meshStandardMaterial color="#111c30" roughness={0.45} metalness={0.1} envMapIntensity={0.5} />
        </mesh>

        {/* wall with a doorway */}
        <Wall x={-6.54} y={2.6} w={10.92} h={5.2} />
        <Wall x={6.54} y={2.6} w={10.92} h={5.2} />
        <Wall x={0} y={OH + (5.2 - OH) / 2} w={OW} h={5.2 - OH} />

        {/* casing */}
        <Trim position={[-OW / 2 - 0.07, (OH + 0.14) / 2, 0.025]} args={[0.14, OH + 0.14, 0.05]} />
        <Trim position={[OW / 2 + 0.07, (OH + 0.14) / 2, 0.025]} args={[0.14, OH + 0.14, 0.05]} />
        <Trim position={[0, OH + 0.07, 0.025]} args={[OW + 0.28, 0.14, 0.05]} />

        {/* the room behind the door */}
        <mesh position={[0, 1.7, -2.05]}>
          <boxGeometry args={[3.2, 3.4, 3.5]} />
          <meshStandardMaterial
            ref={roomMat}
            side={THREE.BackSide}
            color="#ecfdf5"
            emissive="#4ade80"
            emissiveIntensity={0}
            roughness={0.8}
          />
        </mesh>
        <mesh position={[0, 1.9, -3.78]}>
          <planeGeometry args={[1.8, 0.9]} />
          <meshBasicMaterial ref={signMat} map={assets.sign} transparent opacity={0} toneMapped={false} depthWrite={false} />
        </mesh>
        <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, 3.38, -1.7]}>
          <planeGeometry args={[1.6, 1.4]} />
          <meshBasicMaterial ref={ceilingMat} color="#f0fdf4" transparent opacity={0} toneMapped={false} />
        </mesh>
        <pointLight ref={roomLight} position={[0, 2.6, -1.6]} color="#4ade80" intensity={0} distance={9} decay={2} />
        <spotLight
          ref={spill}
          position={[0, 2.5, -1.5]}
          color="#4ade80"
          intensity={0}
          angle={0.8}
          penumbra={1}
          distance={10}
          decay={2}
        />

        {/* light spilling into the doorway and onto the floor */}
        <mesh position={[0, OH / 2, -0.2]}>
          <planeGeometry args={[OW + 0.6, OH + 0.6]} />
          <meshBasicMaterial
            ref={hazeMat}
            map={assets.glow}
            color="#86efac"
            transparent
            opacity={0}
            blending={THREE.AdditiveBlending}
            depthWrite={false}
            toneMapped={false}
          />
        </mesh>
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.012, 1.4]}>
          <planeGeometry args={[3.6, 3.8]} />
          <meshBasicMaterial
            ref={spillMat}
            map={assets.glow}
            color="#4ade80"
            transparent
            opacity={0}
            blending={THREE.AdditiveBlending}
            depthWrite={false}
            toneMapped={false}
          />
        </mesh>

        {/* THE DOOR (pivots on its hinge edge) */}
        <group ref={doorRef} position={[HINGE_X, DOOR_Y, DOOR_Z]}>
          <mesh position={[DW / 2, 0, 0]} material={assets.slab} castShadow receiveShadow>
            <boxGeometry args={[DW, DH, 0.1]} />
          </mesh>

          {/* raised panels, both faces */}
          {assets.panels.map((p) => (
            <group key={`${p.cx}-${p.cy}`}>
              <mesh
                geometry={assets.panelGeos[p.geo]}
                material={p.mat}
                position={[p.cx, p.cy, 0.05]}
                castShadow
              />
              <mesh
                geometry={assets.panelGeos[p.geo]}
                material={p.mat}
                position={[p.cx, p.cy, -0.05]}
                rotation={[0, Math.PI, 0]}
                castShadow
              />
            </group>
          ))}

          {/* hinges */}
          {[1.2, 0, -1.2].map((y) => (
            <mesh key={y} position={[-0.02, y, 0]} castShadow>
              <cylinderGeometry args={[0.032, 0.032, 0.2, 20]} />
              <meshStandardMaterial color={BRASS} metalness={1} roughness={0.3} envMapIntensity={1.2} />
            </mesh>
          ))}

          {/* lever handles (front and back) */}
          <Handle leverRef={leverFront} />
          <Handle leverRef={leverBack} back />

          {/* lock: plate + glowing ring + padlock with a lifting shackle */}
          <group position={[HANDLE_X, 0.55, 0.05]}>
            <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, 0, 0.007]}>
              <cylinderGeometry args={[0.12, 0.12, 0.014, 48]} />
              <meshStandardMaterial color="#1f2937" metalness={0.8} roughness={0.35} envMapIntensity={1} />
            </mesh>
            <mesh position={[0, 0, 0.018]}>
              <torusGeometry args={[0.098, 0.011, 16, 64]} />
              <meshStandardMaterial
                ref={ringMat}
                color="#ef4444"
                emissive="#ef4444"
                emissiveIntensity={1.5}
                metalness={0.3}
                roughness={0.3}
                toneMapped={false}
              />
            </mesh>
            <mesh position={[0, -0.012, 0.03]} castShadow>
              <boxGeometry args={[0.085, 0.07, 0.03]} />
              <meshStandardMaterial color="#94a3b8" metalness={1} roughness={0.3} envMapIntensity={1.3} />
            </mesh>
            <group ref={shackle} position={[-0.026, 0.023, 0.03]}>
              <mesh position={[0.026, 0, 0]} castShadow>
                <torusGeometry args={[0.026, 0.0075, 12, 24, Math.PI]} />
                <meshStandardMaterial color="#cbd5e1" metalness={1} roughness={0.25} envMapIntensity={1.3} />
              </mesh>
            </group>
            <mesh position={[0, 0, 0.045]}>
              <planeGeometry args={[0.55, 0.55]} />
              <meshBasicMaterial
                ref={haloMat}
                map={assets.glow}
                color="#ef4444"
                transparent
                opacity={0.5}
                blending={THREE.AdditiveBlending}
                depthWrite={false}
                toneMapped={false}
              />
            </mesh>
            <pointLight ref={lockLight} position={[0, 0, 0.25]} color="#ef4444" intensity={1.4} distance={1.4} decay={2} />
          </group>
        </group>
      </group>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* public component                                                    */
/* ------------------------------------------------------------------ */

export default function Door3D({
  isOpen,
  autoCloseMs = 5000,
  onClosed,
  height = 520,
  showTestButton = !!import.meta.env?.DEV,
}: Door3DProps) {
  const [testOpen, setTestOpen] = useState(false);

  const handleClosed = () => {
    setTestOpen(false);
    onClosed?.();
  };

  return (
    <div
      style={{
        position: "relative",
        height,
        width: "100%",
        background: "#0f172a",
        borderRadius: 12,
        overflow: "hidden",
      }}
    >
      <Canvas
        shadows="percentage"
        dpr={[1, 2]}
        camera={{ position: [0, 1.62, 4.6], fov: 40 }}
        onCreated={({ camera }) => camera.lookAt(0, 1.62, 0)}
      >
        <Scene
          isOpen={isOpen || testOpen}
          autoCloseMs={autoCloseMs}
          onClosed={handleClosed}
        />
      </Canvas>

      {showTestButton && (
        <button
          type="button"
          onClick={() => setTestOpen(true)}
          disabled={isOpen || testOpen}
          style={{
            position: "absolute",
            left: "50%",
            bottom: 12,
            transform: "translateX(-50%)",
            padding: "8px 16px",
            borderRadius: 8,
            border: "1px solid #475569",
            background: "rgba(15, 23, 42, 0.85)",
            color: "#e2e8f0",
            fontSize: 13,
            cursor: isOpen || testOpen ? "default" : "pointer",
            opacity: isOpen || testOpen ? 0.5 : 1,
          }}
        >
          {isOpen || testOpen ? "Door open…" : "Test open"}
        </button>
      )}
    </div>
  );
}