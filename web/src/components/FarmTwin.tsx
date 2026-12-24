import { Component, Suspense, lazy, useMemo, type ReactNode } from "react";
import FarmFallback, { type SceneZone } from "./FarmFallback";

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
  const saveData = useMemo(() => {
    if (typeof navigator === "undefined") return false;
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    return Boolean(conn?.saveData);
  }, []);
  const fallback = (
    <div className="twin-fallback">
      <FarmFallback zones={zones} illustrative={illustrative} showCaption={false} />
    </div>
  );
  return (
    <div className={`twin-stage ${className}`.trim()}>
      {saveData ? fallback : (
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
