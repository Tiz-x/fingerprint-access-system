import {
  Component,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Canvas, useFrame, useLoader } from "@react-three/fiber";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { type Finger, type FingerStatus } from "./fingers";

interface Props {
  statuses: Record<Finger, FingerStatus>;
  height?: number; // px
  skinTone?: string; // base skin colour
  modelPath?: string; // folder holding hand-left.glb / hand-right.glb
}

/* ------------------------------------------------------------------ */
/* constants                                                           */
/* ------------------------------------------------------------------ */

type Side = "left" | "right";

const STATUS_COLORS: Record<FingerStatus, string> = {
  pending: "#d9a98c", // replaced by skinTone at runtime
  active: "#3b82f6",
  done: "#22c55e",
  error: "#ef4444",
};

const TINT = 0.85; // how strongly a status colour overrides the skin tone

const FINGER_KEYS = ["Thumb", "Index", "Middle", "Ring", "Pinky"] as const;
const BONE_PREFIX = ["thumb", "index", "middle", "ring", "pinky"] as const;

const prefersReducedMotion =
  typeof window !== "undefined" &&
  !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

// The glTF hands are authored with fingers along -y and the palm along ∓x.
// These rotations stand the hand upright with the palm facing the camera.
const ROT: Record<Side, THREE.Matrix4> = {
  right: new THREE.Matrix4().set(0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, 0, 0, 0, 0, 1),
  left: new THREE.Matrix4().set(0, 0, 1, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1),
};
// Centre of each hand after rotation (metres), used to centre it on its anchor
const CENTER: Record<Side, [number, number, number]> = {
  right: [0.0055, 0.0279, -0.0199],
  left: [-0.0066, 0.0277, -0.0181],
};
const SCALE = 18; // metres → scene units

/* ------------------------------------------------------------------ */
/* model preparation                                                   */
/* ------------------------------------------------------------------ */

type Prepared = {
  root: THREE.Object3D;
  geometry: THREE.BufferGeometry;
  material: THREE.MeshPhysicalMaterial;
  colors: THREE.BufferAttribute;
  weights: Float32Array; // 5 finger weights per vertex
  palm: Float32Array; // remaining weight per vertex
  chains: THREE.Vector3[][]; // joint positions per finger, for the scan ring
};

function fingerOfBone(name: string): number {
  if (name.includes("metacarpal") && !name.startsWith("thumb")) return -1; // palm
  return BONE_PREFIX.findIndex((p) => name.startsWith(p));
}

function prepareHand(source: THREE.Object3D): Prepared {
  const root = cloneSkinned(source);
  root.updateMatrixWorld(true);

  let mesh: THREE.SkinnedMesh | undefined;
  root.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh;
  });
  if (!mesh) throw new Error("Hand model has no skinned mesh");

  const geometry = mesh.geometry.clone();
  const count = geometry.attributes.position.count;

  // Per-vertex finger weights from the skin weights
  const boneFinger = mesh.skeleton.bones.map((b) => fingerOfBone(b.name));
  const skinIndex = geometry.getAttribute("skinIndex");
  const skinWeight = geometry.getAttribute("skinWeight");
  const weights = new Float32Array(count * 5);
  const palm = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    let used = 0;
    for (let k = 0; k < 4; k++) {
      const f = boneFinger[skinIndex.getComponent(i, k)];
      const w = skinWeight.getComponent(i, k);
      if (f >= 0) {
        weights[i * 5 + f] += w;
        used += w;
      }
    }
    palm[i] = Math.max(0, 1 - used);
  }

  const colors = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
  geometry.setAttribute("color", colors);

  const material = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    roughness: 0.58,
    metalness: 0,
    sheen: 0.7,
    sheenRoughness: 0.45,
    sheenColor: new THREE.Color("#ffd8c2"),
    clearcoat: 0.12,
    clearcoatRoughness: 0.5,
  });

  mesh.geometry = geometry;
  mesh.material = material;
  mesh.frustumCulled = false;

  // Joint positions (model space) so the scan ring can follow each finger
  const chains = BONE_PREFIX.map((p) => {
    const names =
      p === "thumb"
        ? ["thumb-phalanx-proximal", "thumb-phalanx-distal", "thumb-tip"]
        : [
            `${p}-finger-phalanx-proximal`,
            `${p}-finger-phalanx-intermediate`,
            `${p}-finger-phalanx-distal`,
            `${p}-finger-tip`,
          ];
    return names.map((n) => {
      const bone = root.getObjectByName(n);
      const v = new THREE.Vector3();
      bone?.getWorldPosition(v);
      return v;
    });
  });

  return { root, geometry, material, colors, weights, palm, chains };
}

/* ------------------------------------------------------------------ */
/* scan ring that sweeps along an active finger                        */
/* ------------------------------------------------------------------ */

const Z_AXIS = new THREE.Vector3(0, 0, 1);

function ScanRing({
  chain,
  radius,
  status,
}: {
  chain: THREE.Vector3[];
  radius: number;
  status: FingerStatus;
}) {
  const mesh = useRef<THREE.Mesh>(null);
  const mat = useRef<THREE.MeshBasicMaterial>(null);
  const tmpDir = useMemo(() => new THREE.Vector3(), []);

  useFrame(({ clock }) => {
    const m = mesh.current;
    const mt = mat.current;
    if (!m || !mt) return;
    if (status !== "active") {
      mt.opacity = 0;
      return;
    }
    const segs = chain.length - 1;
    const u = prefersReducedMotion ? 0.5 : (clock.getElapsedTime() * 0.8) % 1;
    const s = Math.min(Math.floor(u * segs), segs - 1);
    const local = u * segs - s;
    m.position.lerpVectors(chain[s], chain[s + 1], local);
    tmpDir.subVectors(chain[s + 1], chain[s]).normalize();
    m.quaternion.setFromUnitVectors(Z_AXIS, tmpDir);
    m.scale.setScalar(1 - 0.25 * u);
    mt.opacity = Math.sin(u * Math.PI) * 0.95;
  });

  return (
    <mesh ref={mesh}>
      <torusGeometry args={[radius, 0.0007, 8, 48]} />
      <meshBasicMaterial
        ref={mat}
        color="#bfdbfe"
        transparent
        opacity={0}
        toneMapped={false}
        depthWrite={false}
      />
    </mesh>
  );
}

/* ------------------------------------------------------------------ */
/* one hand                                                            */
/* ------------------------------------------------------------------ */

function Hand({
  side,
  url,
  statuses,
  skinTone,
  x,
}: {
  side: Side;
  url: string;
  statuses: Record<Finger, FingerStatus>;
  skinTone: string;
  x: number;
}) {
  const gltf = useLoader(GLTFLoader, url);
  const model = useMemo(() => prepareHand(gltf.scene), [gltf]);
  useEffect(
    () => () => {
      model.geometry.dispose();
      model.material.dispose();
    },
    [model],
  );

  const modelRef = useRef(model);
  useEffect(() => {
    modelRef.current = model;
  }, [model]);

  const skin = useMemo(() => new THREE.Color(skinTone), [skinTone]);
  const targets = useMemo(
    () => ({
      pending: skin.clone(),
      active: skin.clone().lerp(new THREE.Color(STATUS_COLORS.active), TINT),
      done: skin.clone().lerp(new THREE.Color(STATUS_COLORS.done), TINT),
      error: skin.clone().lerp(new THREE.Color(STATUS_COLORS.error), TINT),
    }),
    [skin],
  );

  const current = useMemo(() => FINGER_KEYS.map(() => skin.clone()), [skin]);
  const shown = useMemo(() => FINGER_KEYS.map(() => new THREE.Color()), []);
  const prev = useRef<FingerStatus[]>(FINGER_KEYS.map(() => "pending"));
  const changedAt = useRef<number[]>(FINGER_KEYS.map(() => -10));

  const quaternion = useMemo(
    () => new THREE.Quaternion().setFromRotationMatrix(ROT[side]),
    [side],
  );
  const c = CENTER[side];
  const mirror = side === "left" ? -1 : 1;

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();

    FINGER_KEYS.forEach((key, k) => {
      const status = statuses[`${side}${key}` as Finger];
      if (prev.current[k] !== status) {
        prev.current[k] = status;
        changedAt.current[k] = t;
      }
      const since = t - changedAt.current[k];

      current[k].lerp(targets[status], 0.14);

      let bright = 1;
      if (status === "active") {
        bright = prefersReducedMotion ? 1.15 : 1.1 + 0.25 * Math.sin(t * 4);
      } else if (since < 0.6 && !prefersReducedMotion) {
        // quick flash when a finger succeeds or fails
        const flash = Math.exp(-since * 5);
        bright = 1 + (status === "error" ? 0.8 * Math.abs(Math.sin(since * 14)) : 0.6) * flash;
      }
      shown[k].copy(current[k]).multiplyScalar(bright);
    });

    // Blend the five finger colours into the mesh by skin weight
    const m = modelRef.current;
    const arr = m.colors.array as Float32Array;
    const { weights, palm } = m;
    const n = palm.length;
    for (let i = 0; i < n; i++) {
      const pw = palm[i];
      let r = skin.r * pw;
      let g = skin.g * pw;
      let b = skin.b * pw;
      const o = i * 5;
      for (let k = 0; k < 5; k++) {
        const w = weights[o + k];
        if (w > 0) {
          const col = shown[k];
          r += col.r * w;
          g += col.g * w;
          b += col.b * w;
        }
      }
      arr[i * 3] = r;
      arr[i * 3 + 1] = g;
      arr[i * 3 + 2] = b;
    }
    m.colors.needsUpdate = true;
  });

  return (
    <group position={[x, 0, 0]} rotation={[-0.1, mirror * -0.15, 0]}>
      <group
        scale={SCALE}
        position={[-c[0] * SCALE, -c[1] * SCALE, -c[2] * SCALE]}
      >
        <group quaternion={quaternion}>
          <primitive object={model.root} />
          {FINGER_KEYS.map((key, k) => (
            <ScanRing
              key={key}
              chain={model.chains[k]}
              radius={k === 0 ? 0.0125 : 0.0105}
              status={statuses[`${side}${key}` as Finger]}
            />
          ))}
        </group>
      </group>
    </group>
  );
}

/* ------------------------------------------------------------------ */
/* rig: subtle pointer parallax + breathing                            */
/* ------------------------------------------------------------------ */

function Rig({ children }: { children: ReactNode }) {
  const ref = useRef<THREE.Group>(null);
  useFrame(({ pointer, clock }) => {
    const g = ref.current;
    if (!g || prefersReducedMotion) return;
    g.rotation.y += (pointer.x * 0.35 - g.rotation.y) * 0.06;
    g.rotation.x += (-pointer.y * 0.2 - g.rotation.x) * 0.06;
    g.position.y = Math.sin(clock.getElapsedTime() * 0.8) * 0.03;
  });
  return <group ref={ref}>{children}</group>;
}

/* ------------------------------------------------------------------ */
/* error boundary so a missing model file explains itself              */
/* ------------------------------------------------------------------ */

class ModelBoundary extends Component<
  { path: string; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed) {
      return (
        <p style={{ color: "#fca5a5", textAlign: "center", fontSize: 14 }}>
          Couldn’t load the hand models. Put hand-left.glb and hand-right.glb in{" "}
          <code>{this.props.path}</code>.
        </p>
      );
    }
    return this.props.children;
  }
}

/* ------------------------------------------------------------------ */
/* public component                                                    */
/* ------------------------------------------------------------------ */

const labelStyle: CSSProperties = {
  flex: 1,
  textAlign: "center",
  color: "#94a3b8",
  fontSize: 13,
};

export default function HandTracker({
  statuses,
  height = 380,
  skinTone = "#d9a98c",
  modelPath = "/models",
}: Props) {
  const values = Object.values(statuses);
  const done = values.filter((s) => s === "done").length;
  const failed = values.filter((s) => s === "error").length;

  return (
    <div
      role="img"
      aria-label={`Fingerprint scan progress: ${done} of 10 fingers captured, ${failed} failed`}
      style={{ maxWidth: 640, margin: "2rem auto" }}
    >
      <ModelBoundary path={modelPath}>
        <div style={{ height }}>
          <Canvas dpr={[1, 2]} camera={{ position: [0, 0, 8], fov: 35 }}>
            <ambientLight intensity={0.4} />
            <hemisphereLight args={["#dbeafe", "#1e1b18", 0.9]} />
            <directionalLight position={[3, 4, 6]} intensity={2.1} />
            <directionalLight position={[-4, 2, -3]} intensity={1.4} color="#60a5fa" />
            <pointLight position={[0, -3, 4]} intensity={6} color="#ffe8d6" />
            <Suspense fallback={null}>
              <Rig>
                <Hand
                  side="right"
                  url={`${modelPath}/hand-right.glb`}
                  statuses={statuses}
                  skinTone={skinTone}
                  x={-1.65}
                />
                <Hand
                  side="left"
                  url={`${modelPath}/hand-left.glb`}
                  statuses={statuses}
                  skinTone={skinTone}
                  x={1.65}
                />
              </Rig>
            </Suspense>
          </Canvas>
        </div>
      </ModelBoundary>
      <div style={{ display: "flex" }}>
        <span style={labelStyle}>Right Hand</span>
        <span style={labelStyle}>Left Hand</span>
      </div>
    </div>
  );
}