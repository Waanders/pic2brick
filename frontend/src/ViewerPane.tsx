import { useEffect, useRef, useState } from "react";
import { fileUrl } from "./api";
import type { Result } from "./types";
import { Viewer, type Mode } from "./viewer";

interface Props { meshJob: string | null; fromPhoto: boolean; result: Result | null; perLayer: number[] }

export function ViewerPane({ meshJob, fromPhoto, result, perLayer }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const [mode, setMode] = useState<Mode>("bricks");
  const [layer, setLayer] = useState(1);
  const [support, setSupport] = useState(false);
  const [problem, setProblem] = useState("");
  const layers = result?.stats.layers ?? 0;

  useEffect(() => {
    try {
      viewer.current = new Viewer(host.current!);
    } catch {
      setProblem("This browser cannot show 3D graphics (WebGL is not available). Downloads still work.");
    }
    return () => { viewer.current?.destroy(); viewer.current = null; };
  }, []);

  useEffect(() => {
    viewer.current?.setMesh(meshJob && fileUrl(meshJob, "mesh.glb"))
      .catch(() => setProblem("The 3D shape could not be loaded into the viewer."));
  }, [meshJob]);

  useEffect(() => {
    setLayer(layers);
    viewer.current?.setLayer(layers || Infinity);
    viewer.current?.setResult(result);
  }, [result, layers]);

  useEffect(() => { viewer.current?.setMode(mode); }, [mode]);
  useEffect(() => { viewer.current?.setLayer(layer || Infinity); }, [layer]);
  useEffect(() => { viewer.current?.setShowSupport(support); }, [support]);

  const hasSupport = result?.bricks.some((b) => b.support) ?? false;
  return (
    <section className="viewer" aria-label="3D viewer">
      <div className="canvas" ref={host} />
      {problem && <p className="viewer-note" role="alert">{problem}</p>}
      {!meshJob && !result && !problem && (
        <div className="empty">
          <h2>Your brick model appears here</h2>
          <p>Choose a photo on the left, or try a sample to see how it works.</p>
        </div>
      )}
      {!result && meshJob && <p className="viewer-note">{fromPhoto ? "This is the 3D shape made from your photo." : "This is the sample 3D shape."} The bricks are being placed now.</p>}
      {result && (
        <>
          <div className="top-bar">
            <div className="segmented" role="group" aria-label="What to show">
              <button aria-pressed={mode === "bricks"} onClick={() => setMode("bricks")}>Bricks</button>
              <button aria-pressed={mode === "mesh"} onClick={() => setMode("mesh")}>Original 3D shape</button>
            </div>
            <button className="quiet" onClick={() => viewer.current?.resetView()}>Reset view</button>
            {hasSupport && mode === "bricks" && (
              <label className="check chip"><input type="checkbox" checked={support} onChange={(e) => setSupport(e.target.checked)} /> Highlight supports</label>
            )}
          </div>
          {mode === "bricks" && (
            <div className="layer-bar">
              <button aria-label="One layer down" disabled={layer <= 1} onClick={() => setLayer(layer - 1)}>−</button>
              <input type="range" min={1} max={layers} value={layer} aria-label="Layers shown" onChange={(e) => setLayer(+e.target.value)} />
              <button aria-label="One layer up" disabled={layer >= layers} onClick={() => setLayer(layer + 1)}>+</button>
              <output>Layer {layer} of {layers}<small>{perLayer[layer - 1] ?? 0} {perLayer[layer - 1] === 1 ? "brick" : "bricks"} in this layer</small></output>
            </div>
          )}
        </>
      )}
    </section>
  );
}
