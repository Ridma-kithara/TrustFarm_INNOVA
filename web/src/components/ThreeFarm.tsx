import { useEffect, useRef, useState } from "react";
import FarmFallback, { type SceneZone } from "./FarmFallback";

export type { SceneZone };

type Props = {
  zones?: SceneZone[];
  interactive?: boolean;
  /** Decorative, clearly labelled field diorama for marketing pages. */
  illustrative?: boolean;
  className?: string;
};

const TRUST_COLORS: Record<string, number> = {
  green: 0x62e6a5,
  amber: 0xfbbf4a,
  red: 0xfb7185,
  neutral: 0x94a8a0,
};

function toneFor(level: string | null | undefined): keyof typeof TRUST_COLORS {
  const l = (level || "").toLowerCase();
  if (l === "green") return "green";
  if (l === "amber") return "amber";
  if (l === "red") return "red";
  return "neutral";
}

export default function ThreeFarm({ zones = [], interactive = true, illustrative = false, className = "" }: Props) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const zonesRef = useRef<SceneZone[]>(zones);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    zonesRef.current = zones;
    // Update beacons lazily after scene creation through a custom event on the mount node.
    mountRef.current?.dispatchEvent(new CustomEvent("tf:zones"));
  }, [zones]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    let disposed = false;
    let cleanup: (() => void) | null = null;

    (async () => {
      try {
        // Verify WebGL availability before loading Three.js work.
        const probe = document.createElement("canvas");
        const gl = probe.getContext("webgl2") || probe.getContext("webgl");
        if (!gl) { setFailed(true); return; }
        const THREE = await import("three");
        if (disposed) return;

        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setClearColor(0x000000, 0);
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.domElement.className = "three-canvas";
        renderer.domElement.setAttribute("aria-hidden", "true");
        mount.innerHTML = "";
        mount.appendChild(renderer.domElement);

        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 120);
        camera.position.set(9.4, 7.8, 11.2);
        camera.lookAt(0, 0.5, 0);

        scene.add(new THREE.HemisphereLight(0xd9fff0, 0x173223, 1.15));
        const dir = new THREE.DirectionalLight(0xfff1cf, 2.1);
        dir.position.set(7, 12, 5);
        scene.add(dir);
        const rim = new THREE.DirectionalLight(0x6fd6ff, 0.9);
        rim.position.set(-8, 5, -7);
        scene.add(rim);

        const world = new THREE.Group();
        world.position.y = -0.6;
        scene.add(world);

        const disposables: Array<{ dispose: () => void }> = [];
        const material = (opts: any) => {
          const m = new THREE.MeshStandardMaterial({ roughness: 0.82, metalness: 0.04, ...opts });
          disposables.push(m);
          return m;
        };
        const geo = (g: any) => { disposables.push(g); return g; };

        // Island base + soil skirt
        const grass = new THREE.Mesh(
          geo(new THREE.CylinderGeometry(6.2, 6.0, 0.46, 64)),
          material({ color: 0x2c6f4a, roughness: 0.95 }),
        );
        grass.position.y = -0.23;
        world.add(grass);
        const soil = new THREE.Mesh(
          geo(new THREE.CylinderGeometry(5.75, 4.2, 1.35, 48)),
          material({ color: 0x3b2c20, roughness: 1 }),
        );
        soil.position.y = -1.05;
        world.add(soil);
        const rimRing = new THREE.Mesh(
          geo(new THREE.TorusGeometry(6.02, 0.06, 8, 96)),
          material({ color: 0x3d8f60, roughness: 0.8 }),
        );
        rimRing.rotation.x = Math.PI / 2;
        rimRing.position.y = -0.01;
        world.add(rimRing);

        // Fields
        const fieldDefs = [
          { x: -2.75, z: -1.85, w: 3.5, d: 2.55, color: 0x3f9a5d, rows: 6, cols: 9 },
          { x: 1.55, z: -2.15, w: 3.3, d: 2.15, color: 0x4aa968, rows: 5, cols: 8 },
          { x: -2.3, z: 1.72, w: 3.1, d: 2.35, color: 0x338655, rows: 5, cols: 8 },
          { x: 2.35, z: 1.55, w: 2.9, d: 2.25, color: 0x51b372, rows: 5, cols: 7 },
        ];
        const plantGeo = geo(new THREE.ConeGeometry(0.085, 0.38, 5));
        const plantMat = material({ color: 0xffffff, roughness: 0.7, flatShading: true });
        const totalPlants = fieldDefs.reduce((sum, f) => sum + f.rows * f.cols, 0);
        const plants = new THREE.InstancedMesh(plantGeo, plantMat, totalPlants);
        const dummy = new THREE.Object3D();
        const color = new THREE.Color();
        let pIdx = 0;
        const plantPalette = [0x8fe08f, 0x67c97b, 0x9be38b, 0x52b86a, 0x7bd67f];
        for (const f of fieldDefs) {
          const patch = new THREE.Mesh(
            geo(new THREE.BoxGeometry(f.w, 0.14, f.d)),
            material({ color: 0x6a4a33, roughness: 1 }),
          );
          patch.position.set(f.x, 0.07, f.z);
          world.add(patch);
          const inner = new THREE.Mesh(
            geo(new THREE.BoxGeometry(f.w - 0.18, 0.05, f.d - 0.18)),
            material({ color: f.color, roughness: 0.9 }),
          );
          inner.position.set(f.x, 0.155, f.z);
          world.add(inner);
          for (let r = 0; r < f.rows; r++) {
            for (let c = 0; c < f.cols; c++) {
              const px = f.x - f.w / 2 + 0.32 + (c / Math.max(1, f.cols - 1)) * (f.w - 0.64);
              const pz = f.z - f.d / 2 + 0.3 + (r / Math.max(1, f.rows - 1)) * (f.d - 0.6);
              const scale = 0.78 + ((r * 7 + c * 13) % 10) * 0.035;
              dummy.position.set(px, 0.18 + 0.19 * scale, pz);
              dummy.scale.set(scale, scale, scale);
              dummy.rotation.y = (r + c) * 0.6;
              dummy.updateMatrix();
              plants.setMatrixAt(pIdx, dummy.matrix);
              plants.setColorAt(pIdx, color.setHex(plantPalette[(r * 3 + c + f.rows) % plantPalette.length]));
              pIdx++;
            }
          }
        }
        plants.instanceMatrix.needsUpdate = true;
        if (plants.instanceColor) plants.instanceColor.needsUpdate = true;
        world.add(plants);

        // Pond
        const pond = new THREE.Mesh(
          geo(new THREE.CircleGeometry(0.82, 32)),
          material({ color: 0x3aa7d8, roughness: 0.18, metalness: 0.35, emissive: 0x0e4c6d, emissiveIntensity: 0.45 }),
        );
        pond.rotation.x = -Math.PI / 2;
        pond.position.set(0.1, 0.16, 0.35);
        world.add(pond);
        const pondRim = new THREE.Mesh(
          geo(new THREE.TorusGeometry(0.86, 0.08, 8, 36)),
          material({ color: 0x8b7a5c, roughness: 0.9 }),
        );
        pondRim.rotation.x = Math.PI / 2;
        pondRim.position.set(0.1, 0.14, 0.35);
        world.add(pondRim);

        // Farmhouse
        const house = new THREE.Group();
        const houseBody = new THREE.Mesh(geo(new THREE.BoxGeometry(0.95, 0.62, 0.78)), material({ color: 0xf1ead7, roughness: 0.85 }));
        houseBody.position.y = 0.31;
        const roof = new THREE.Mesh(geo(new THREE.ConeGeometry(0.82, 0.52, 4)), material({ color: 0xc96a45, roughness: 0.8 }));
        roof.rotation.y = Math.PI / 4;
        roof.position.y = 0.88;
        const door = new THREE.Mesh(geo(new THREE.BoxGeometry(0.2, 0.32, 0.05)), material({ color: 0x5c402c, roughness: 0.8 }));
        door.position.set(0, 0.18, 0.4);
        house.add(houseBody, roof, door);
        house.position.set(-4.45, 0.12, 0.9);
        house.rotation.y = 0.45;
        world.add(house);

        // Greenhouse
        const gh = new THREE.Group();
        const ghBody = new THREE.Mesh(
          geo(new THREE.BoxGeometry(1.35, 0.58, 0.86)),
          material({ color: 0xc9eff3, roughness: 0.15, metalness: 0.05, transparent: true, opacity: 0.72 }),
        );
        ghBody.position.y = 0.29;
        const ghRoof = new THREE.Mesh(
          geo(new THREE.CylinderGeometry(0.47, 0.47, 1.35, 12, 1, false, 0, Math.PI)),
          material({ color: 0xd9f6fa, roughness: 0.12, transparent: true, opacity: 0.66 }),
        );
        ghRoof.rotation.z = Math.PI / 2;
        ghRoof.position.y = 0.58;
        const ghFrame = new THREE.Mesh(geo(new THREE.BoxGeometry(1.39, 0.06, 0.9)), material({ color: 0x6f8f83, roughness: 0.5 }));
        ghFrame.position.y = 0.58;
        gh.add(ghBody, ghRoof, ghFrame);
        gh.position.set(4.25, 0.12, 0.55);
        gh.rotation.y = -0.5;
        world.add(gh);

        // Trees around the rim
        const treeSpots = [[-5.0, -2.4], [-4.1, -3.4], [-5.2, 2.6], [-3.7, 3.7], [5.0, -2.6], [4.2, -3.5], [5.1, -0.5], [4.6, 2.7], [3.4, 3.5], [0.2, 4.5], [-0.8, -4.2]];
        const trunkGeo = geo(new THREE.CylinderGeometry(0.06, 0.09, 0.42, 6));
        const crownGeo = geo(new THREE.ConeGeometry(0.33, 0.95, 6));
        const trunkMat = material({ color: 0x6c4c33, roughness: 1 });
        const crownMats = [material({ color: 0x1f6e48, flatShading: true }), material({ color: 0x2a8456, flatShading: true }), material({ color: 0x1a5c3d, flatShading: true })];
        treeSpots.forEach(([tx, tz], i) => {
          const tree = new THREE.Group();
          const trunk = new THREE.Mesh(trunkGeo, trunkMat);
          trunk.position.y = 0.21;
          const crown = new THREE.Mesh(crownGeo, crownMats[i % crownMats.length]);
          crown.position.y = 0.82;
          const s = 0.82 + (i % 4) * 0.12;
          tree.add(trunk, crown);
          tree.scale.setScalar(s);
          tree.position.set(tx, 0.08, tz);
          world.add(tree);
        });

        // Sensor towers (mapped to live zone trust when supplied)
        const towerPositions = [
          [-2.9, -1.95], [1.7, -2.25], [-2.35, 1.75], [2.45, 1.6], [0.05, -2.85], [0.9, 3.35],
        ];
        const beacons: Array<{ mat: any; ringMat: any; ring: any; light?: any; baseColor: number; targetColor: number; phase: number }> = [];
        const poleGeo = geo(new THREE.CylinderGeometry(0.04, 0.065, 1.75, 8));
        const poleMat = material({ color: 0xd7e2dc, roughness: 0.45, metalness: 0.5 });
        const headGeo = geo(new THREE.BoxGeometry(0.3, 0.2, 0.18));
        const headMat = material({ color: 0xf5f2e8, roughness: 0.6 });
        const panelGeo = geo(new THREE.BoxGeometry(0.42, 0.03, 0.3));
        const panelMat = material({ color: 0x1c3d6e, roughness: 0.3, metalness: 0.55, emissive: 0x0a1c36, emissiveIntensity: 0.5 });
        const ringGeo = geo(new THREE.TorusGeometry(0.32, 0.015, 8, 40));
        const beaconGeo = geo(new THREE.SphereGeometry(0.115, 20, 16));
        towerPositions.forEach(([tx, tz], i) => {
          const g = new THREE.Group();
          const pole = new THREE.Mesh(poleGeo, poleMat);
          pole.position.y = 0.875;
          const head = new THREE.Mesh(headGeo, headMat);
          head.position.y = 1.72;
          const panel = new THREE.Mesh(panelGeo, panelMat);
          panel.position.set(0.24, 1.28, 0.06);
          panel.rotation.z = -0.55;
          panel.rotation.y = 0.4;
          const beaconMat = new THREE.MeshStandardMaterial({
            color: TRUST_COLORS.neutral, emissive: TRUST_COLORS.neutral, emissiveIntensity: 1.6, roughness: 0.3,
          });
          disposables.push(beaconMat);
          const beacon = new THREE.Mesh(beaconGeo, beaconMat);
          beacon.position.y = 1.9;
          const ringMat = new THREE.MeshBasicMaterial({ color: TRUST_COLORS.neutral, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });
          disposables.push(ringMat);
          const ring = new THREE.Mesh(ringGeo, ringMat);
          ring.rotation.x = Math.PI / 2;
          ring.position.y = 1.9;
          g.add(pole, head, panel, beacon, ring);
          g.position.set(tx, 0.14, tz);
          world.add(g);
          beacons.push({ mat: beaconMat, ringMat, ring, baseColor: TRUST_COLORS.neutral, targetColor: TRUST_COLORS.neutral, phase: i * 0.9 });
        });

        // Ambient floating data motes (abstract, decorative)
        const moteCount = 46;
        const motePositions = new Float32Array(moteCount * 3);
        for (let i = 0; i < moteCount; i++) {
          const a = (i / moteCount) * Math.PI * 2 * 3.1;
          const r = 1.2 + (i % 9) * 0.51;
          motePositions[i * 3] = Math.cos(a) * r;
          motePositions[i * 3 + 1] = 0.7 + ((i * 37) % 100) / 100 * 3.4;
          motePositions[i * 3 + 2] = Math.sin(a) * r;
        }
        const moteGeo = geo(new THREE.BufferGeometry());
        moteGeo.setAttribute("position", new THREE.BufferAttribute(motePositions, 3));
        disposables.push(moteGeo);
        const moteMat = new THREE.PointsMaterial({ color: 0xbdf7d9, size: 0.055, transparent: true, opacity: 0.5, depthWrite: false });
        disposables.push(moteMat);
        const motes = new THREE.Points(moteGeo, moteMat);
        world.add(motes);

        // Apply live trust colours to beacons
        const applyZones = () => {
          const list = zonesRef.current;
          beacons.forEach((b, i) => {
            let tone: keyof typeof TRUST_COLORS = "neutral";
            if (list.length) {
              const z = list[i % list.length];
              tone = toneFor(z.level);
            } else if (illustrative) {
              tone = i === 1 ? "amber" : "green";
            }
            b.targetColor = TRUST_COLORS[tone];
          });
        };
        applyZones();
        // Snap initial colors so the first frame already reflects live data.
        beacons.forEach((b) => {
          b.baseColor = b.targetColor;
          b.mat.color.setHex(b.targetColor);
          b.mat.emissive.setHex(b.targetColor);
          b.ringMat.color.setHex(b.targetColor);
        });
        const onZones = () => applyZones();
        mount.addEventListener("tf:zones", onZones);

        // Camera interaction and motion preferences
        const reduceQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)");
        let reduced = Boolean(reduceQuery?.matches);
        const onReduceChange = () => { reduced = Boolean(reduceQuery?.matches); };
        reduceQuery?.addEventListener?.("change", onReduceChange);

        let pointerX = 0, pointerY = 0;
        const onPointer = (e: PointerEvent) => {
          if (!interactive) return;
          const rect = mount.getBoundingClientRect();
          pointerX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
          pointerY = ((e.clientY - rect.top) / rect.height) * 2 - 1;
        };
        const onLeave = () => { pointerX = 0; pointerY = 0; };
        mount.addEventListener("pointermove", onPointer);
        mount.addEventListener("pointerleave", onLeave);

        let visible = true;
        let raf = 0;
        let running = false;
        const clockStart = performance.now();
        const targetCol = new THREE.Color();
        const canAnimate = () => !reduced && visible && document.visibilityState !== "hidden" && !disposed;

        const render = (now: number, animate = true) => {
          const t = (now - clockStart) / 1000;
          // Fade beacons to their live colour targets (reuse one Color to avoid per-frame GC).
          for (const b of beacons) {
            const target = b.targetColor;
            const c = b.mat.color;
            targetCol.setHex(target);
            if (animate) {
              c.lerp(targetCol, 0.08);
              b.mat.emissive.copy(c);
              b.ringMat.color.copy(c);
            } else {
              c.setHex(target); b.mat.emissive.setHex(target); b.ringMat.color.setHex(target);
            }
            if (!reduced) {
              const pulse = ((t * 0.55 + b.phase) % 1 + 1) % 1;
              b.ring.scale.setScalar(0.9 + pulse * 1.9);
              b.ringMat.opacity = Math.sin(pulse * Math.PI) * 0.55;
              b.mat.emissiveIntensity = 1.35 + Math.sin(t * 2 + b.phase) * 0.35;
            } else {
              b.ringMat.opacity = 0;
              b.mat.emissiveIntensity = 1.35;
            }
          }
          if (!reduced) {
            const orbit = Math.sin(t * 0.13) * 0.42;
            const baseAngle = 0.78;
            const angle = baseAngle + orbit + (interactive ? pointerX * 0.28 : 0);
            const radius = 15.2;
            const height = 7.4 + (interactive ? -pointerY * 0.8 : 0) + Math.sin(t * 0.21) * 0.25;
            camera.position.set(Math.sin(angle) * radius, height, Math.cos(angle) * radius);
            camera.lookAt(0, 0.55, 0);
            motes.rotation.y = t * 0.035;
            motes.position.y = Math.sin(t * 0.5) * 0.12;
            world.rotation.y = Math.sin(t * 0.08) * 0.04;
          } else {
            camera.position.set(Math.sin(0.78) * 15.2, 7.6, Math.cos(0.78) * 15.2);
            camera.lookAt(0, 0.55, 0);
          }
          renderer.render(scene, camera);
        };

        const loop = (now: number) => {
          if (disposed) { running = false; return; }
          if (!canAnimate()) { running = false; render(now, false); return; }
          render(now);
          raf = requestAnimationFrame(loop);
        };
        const startLoop = () => {
          if (disposed || running || reduced) return;
          if (!visible || document.visibilityState === "hidden") { render(performance.now(), false); return; }
          running = true;
          raf = requestAnimationFrame(loop);
        };
        const stopLoop = () => {
          running = false;
          cancelAnimationFrame(raf);
          raf = 0;
        };

        const io = new IntersectionObserver((entries) => {
          visible = entries[0]?.isIntersecting ?? true;
          if (visible) startLoop();
          else stopLoop();
        }, { threshold: 0.05 });
        io.observe(mount);

        const resize = () => {
          const rect = mount.getBoundingClientRect();
          const w = Math.max(1, Math.floor(rect.width));
          const h = Math.max(1, Math.floor(rect.height));
          renderer.setSize(w, h, false);
          camera.aspect = w / h;
          // Pull the camera back on narrow portrait containers so the island stays in frame.
          const aspect = camera.aspect;
          const dist = aspect < 1 ? 1.22 : aspect < 1.4 ? 1.1 : 1;
          camera.position.setLength(16.6 * dist);
          camera.updateProjectionMatrix();
          if (!running) render(performance.now(), false);
        };
        const ro = new ResizeObserver(resize);
        ro.observe(mount);
        resize();

        const onVisibility = () => {
          if (document.visibilityState === "hidden") stopLoop();
          else if (!reduced) startLoop();
          else render(performance.now(), false);
        };
        document.addEventListener("visibilitychange", onVisibility);
        // Render one static frame immediately so there is never a blank canvas while loading.
        render(performance.now(), false);
        setReady(true);
        if (!reduced) startLoop();

        const onContextLost = (e: Event) => {
          e.preventDefault();
          setFailed(true);
        };
        renderer.domElement.addEventListener("webglcontextlost", onContextLost);

        cleanup = () => {
          stopLoop();
          ro.disconnect();
          io.disconnect();
          document.removeEventListener("visibilitychange", onVisibility);
          reduceQuery?.removeEventListener?.("change", onReduceChange);
          mount.removeEventListener("pointermove", onPointer);
          mount.removeEventListener("pointerleave", onLeave);
          mount.removeEventListener("tf:zones", onZones);
          renderer.domElement?.removeEventListener("webglcontextlost", onContextLost);
          disposables.forEach((d) => { try { d.dispose(); } catch { /* ignore */ } });
          renderer.dispose();
          if (renderer.domElement.parentNode === mount) mount.removeChild(renderer.domElement);
        };
      } catch {
        if (!disposed) setFailed(true);
      }
    })();

    return () => {
      disposed = true;
      cleanup?.();
    };
    // Scene is built once; live zone updates are sent through the tf:zones event.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (failed) {
    return (
      <div className={`three-farm three-farm-fallback ${className}`.trim()}>
        <FarmFallback zones={zones} illustrative={illustrative} />
      </div>
    );
  }

  return (
    <div className={`three-farm ${className}`.trim()}>
      <div ref={mountRef} className="three-mount" aria-hidden="true" />
      {!ready && (
        <div className="three-placeholder" aria-hidden="true">
          <FarmFallback zones={zones} illustrative={illustrative} />
          <span className="three-loading-glow" />
        </div>
      )}
    </div>
  );
}
