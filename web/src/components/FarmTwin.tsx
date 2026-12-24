import { Component, Suspense, lazy, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import FarmFallback, { type SceneZone } from "./FarmFallback";
import { usePrefersReducedMotion } from "../lib/hooks";

const ThreeFarm = lazy(() => import("./ThreeFarm"));

class SceneBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export type FarmTwinProps = {
  zones?: SceneZone[];
  interactive?: boolean;
  illustrative?: boolean;
  className?: string;
  overlay?: ReactNode;
  /** Caption shown below/above the scene for clarity about what colours mean. */
  caption?: ReactNode;
};

/**
 * Progressive, lazy-loaded 3D field twin. Falls back to an SVG illustration when
 * WebGL is unavailable, Save-Data is requested, or the scene chunk fails to load.
 */
export default function FarmTwin({ zones = [], interactive = true, illustrative = false, className = "", overlay, caption }: FarmTwinProps) {
  const reduced = usePrefersReducedMotion();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const saveData = useMemo(() => {
    if (typeof navigator === "undefined") return false;
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    return Boolean(conn?.saveData) || conn?.effectiveType === "slow-2g";
  }, []);
  useEffect(() => {
    if (reduced || saveData) return;
    const el = stageRef.current;
    if (!el || typeof IntersectionObserver === "undefined") { setNearViewport(true); return; }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setNearViewport(true);
        io.disconnect();
      }
    }, { rootMargin: "240px" });
    io.observe(el);
    return () => io.disconnect();
  }, [reduced, saveData]);
  const fallback = (
    <div className="twin-fallback">
      <FarmFallback zones={zones} illustrative={illustrative} showCaption={false} />
    </div>
  );
  const use3D = !saveData && !reduced && nearViewport;
  return (
    <div ref={stageRef} className={`twin-stage ${className}`.trim()}>
      {!use3D ? fallback : (
        <SceneBoundary fallback={fallback}>
          <Suspense fallback={fallback}>
            <ThreeFarm zones={zones} interactive={interactive} illustrative={illustrative} />
          </Suspense>
        </SceneBoundary>
      )}
      {overlay}
      {caption && <div className="twin-caption">{caption}</div>}
    </div>
  );
}
