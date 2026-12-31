import { Box, Minus, Plus, Scan } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { fileUrl } from "./api";
import type { Result } from "./types";
import { Range } from "./ui";
import { Viewer, type Mode } from "./viewer";

interface Props {
  meshJob: string | null; result: Result | null; perLayer: number[]; highlight: boolean;
  shapeNote: string; progress: ReactNode;
}

export function ViewerPane({ meshJob, result, perLayer, highlight, shapeNote, progress }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const [mode, setMode] = useState<Mode>("bricks");
  const [layer, setLayer] = useState(1);
  const [wire, setWire] = useState(false);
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
  useEffect(() => { viewer.current?.setShowSupport(highlight); }, [highlight, result]);
  useEffect(() => { viewer.current?.setWireframe(wire); }, [wire, result, meshJob]);

  const count = perLayer[layer - 1] ?? 0;
  return (
    <section className="viewer" aria-label="3D viewer">
      <div className="canvas" ref={host} />
      {problem && <p className="viewer-problem" role="alert">{problem}</p>}
      {result && (
        <>
          <div className="tabs" role="group" aria-label="What to show">
            <button aria-pressed={mode === "bricks"} onClick={() => setMode("bricks")}>Bricks</button>
            <button aria-pressed={mode === "mesh"} onClick={() => setMode("mesh")}>3D shape</button>
          </div>
          <div className="tools">
            <button className="btn icon" aria-label="Wireframe" title="Wireframe" aria-pressed={wire} onClick={() => setWire(!wire)}><Box size={16} aria-hidden /></button>
            <button className="btn icon" aria-label="Reset view" title="Reset view" onClick={() => viewer.current?.resetView()}><Scan size={16} aria-hidden /></button>
          </div>
        </>
      )}
      {progress ? <div className={`float progress-card${meshJob ? "" : " center"}`}>{progress}</div>
        : result && mode === "bricks" ? (
          <div className="float layers">
            <button className="btn icon ghost" aria-label="One layer down" disabled={layer <= 1} onClick={() => setLayer(layer - 1)}><Minus size={16} aria-hidden /></button>
            <Range label="Layers shown" min={1} max={layers} value={layer} onChange={setLayer} />
            <button className="btn icon ghost" aria-label="One layer up" disabled={layer >= layers} onClick={() => setLayer(layer + 1)}><Plus size={16} aria-hidden /></button>
            <output>Layer {layer} of {layers}<small>{count} {count === 1 ? "brick" : "bricks"}</small></output>
          </div>
        ) : result && shapeNote ? <p className="float shape-note">{shapeNote}</p> : null}
    </section>
  );
}
