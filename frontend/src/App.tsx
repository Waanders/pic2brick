import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, createJob, fileUrl, getConfig, getJob, getResult, rebuildJob } from "./api";
import type { Config, Job, Options, Result } from "./types";
import { ViewerPane } from "./ViewerPane";

const STEPS = ["Photo to 3D shape", "Shape to colored cells", "Cells to bricks"];
const DEFAULTS: Options = { size: 32, hollow: false, shell: 2, up: "auto", yaw: 0 };
const UPS: [string, string][] = [["auto", "As delivered"], ["x", "+X"], ["-x", "−X"], ["y", "+Y"], ["-y", "−Y"], ["z", "+Z"], ["-z", "−Z"]];
const jobInUrl = () => /^#([0-9a-f]{32})$/.exec(location.hash)?.[1] ?? null;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function App() {
  const [config, setConfig] = useState<Config | null>(null);
  const [photo, setPhoto] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [options, setOptions] = useState(DEFAULTS);
  const [jobId, setJobId] = useState<string | null>(jobInUrl);
  const [job, setJob] = useState<Job | null>(null);
  const [shown, setShown] = useState<{ id: string; result: Result } | null>(null);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => { getConfig().then(setConfig, (e) => setError(e.message)); }, []);

  useEffect(() => {
    if (!photo) return setPreview("");
    const url = URL.createObjectURL(photo);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  // Follow the current job until it ends.
  useEffect(() => {
    if (!jobId) return;
    let stop = false;
    history.replaceState(null, "", `#${jobId}`);
    (async () => {
      let misses = 0;
      while (!stop) {
        try {
          const j = await getJob(jobId);
          misses = 0;
          if (stop) return;
          setJob(j);
          setOptions(j.options);
          if (j.state === "done") {
            const result = await getResult(jobId);
            if (!stop) setShown({ id: jobId, result });
            return;
          }
          if (j.state === "failed") return;
        } catch (e) {
          if (stop) return;
          if ((e as ApiError).status === 404) {
            history.replaceState(null, "", " ");
            setJobId(null);
            return setError("That model is no longer on the server.");
          }
          if (++misses > 20) return setError((e as Error).message);
        }
        await sleep(misses ? 2000 : 600);
      }
    })();
    return () => { stop = true; };
  }, [jobId]);

  const busy = sending || (!!jobId && !error && (!job || job.id !== jobId || job.state === "queued" || job.state === "running" || (job.state === "done" && shown?.id !== jobId)));

  async function start(make: () => Promise<{ id: string }>, keepModel = false) {
    setError("");
    setSending(true);
    try {
      const { id } = await make();
      setJob(null);
      if (!keepModel) setShown(null);
      setJobId(id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  }

  function choose(f?: File) {
    setError("");
    if (!f) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(f.type)) return setError("Use a JPEG, PNG or WebP photo.");
    if (f.size > 20_000_000) return setError("This photo is larger than 20 MB.");
    setPhoto(f);
  }

  const perLayer = useMemo(() => {
    const n = new Array<number>(shown?.result.stats.layers ?? 0).fill(0);
    for (const b of shown?.result.bricks ?? []) n[b.z]++;
    return n;
  }, [shown]);

  const set = (o: Partial<Options>) => setOptions((p) => ({ ...p, ...o }));
  const meshJob = shown?.id ?? (job?.mesh_ready ? job.id : null);
  const s = shown?.result.stats;
  return (
    <div className="app">
      <aside className="panel controls">
        <header>
          <h1>Pic2Brick</h1>
          <p>Turn a photo into a buildable, LEGO-compatible brick model.</p>
        </header>
        {config?.demo && (
          <p className="notice"><strong>Demo mode.</strong> No 3D service is connected, so your photo is not used. You get a sample model instead.</p>
        )}

        <div className={`drop${dragging ? " over" : ""}`}
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); choose(e.dataTransfer.files[0]); }}>
          {preview && <img src={preview} alt="Your photo" />}
          <button className="quiet" onClick={() => picker.current!.click()}>{photo ? "Choose another photo" : "Choose a photo"}</button>
          <small>{photo ? photo.name : "Or drop it here. One object, plain background, whole object in view."}</small>
          <input ref={picker} type="file" accept="image/jpeg,image/png,image/webp" hidden aria-label="Photo"
            onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ""; }} />
        </div>

        <fieldset disabled={busy}>
          <label className="field">
            <span>Longest side <output>{options.size} studs, {(options.size * 0.8).toFixed(1)} cm</output></span>
            <input type="range" min={16} max={64} value={options.size} onChange={(e) => set({ size: +e.target.value })} />
          </label>
          <label className="check"><input type="checkbox" checked={options.hollow} onChange={(e) => set({ hollow: e.target.checked })} /> Hollow inside, to save bricks</label>
          {options.hollow && (
            <label className="field">
              <span>Wall thickness <output>{options.shell} {options.shell === 1 ? "stud" : "studs"}</output></span>
              <input type="range" min={1} max={6} value={options.shell} onChange={(e) => set({ shell: +e.target.value })} />
            </label>
          )}
          <button className="primary" disabled={!photo} onClick={() => start(() => createJob({ photo: photo! }, options))}>Make brick model</button>
          {shown && (
            <details>
              <summary>Rebuild this shape with new settings</summary>
              <p>Uses the 3D shape you already have. Size and hollow above also apply.</p>
              <label className="row">Side that points up
                <select value={options.up} onChange={(e) => set({ up: e.target.value })}>{UPS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
              </label>
              <label className="field"><span>Turn <output>{options.yaw}°</output></span>
                <input type="range" min={-180} max={180} step={5} value={options.yaw} onChange={(e) => set({ yaw: +e.target.value })} />
              </label>
              <button className="quiet" onClick={() => start(() => rebuildJob(shown.id, options), true)}>Rebuild</button>
            </details>
          )}
        </fieldset>

        {busy && (
          <ol className="steps" aria-live="polite">
            {STEPS.map((t, i) => {
              const step = job?.step ?? 1, state = i + 1 < step ? "done" : i + 1 === step ? "now" : "next";
              return (
                <li key={t} className={state}>
                  {t}
                  {state === "now" && <><progress max={1} value={job?.progress ?? 0} /><small>{sending ? "Uploading" : job?.label ?? "Starting"}</small></>}
                </li>
              );
            })}
          </ol>
        )}
        {(error || (job?.state === "failed" && !busy)) && <p className="error" role="alert">{error || job?.error}</p>}

        {config && (
          <div className="samples">
            <span>Try a sample</span>
            {config.samples.map((n) => (
              <button key={n} className="quiet" disabled={busy} onClick={() => start(() => createJob({ sample: n }, options))}>{n}</button>
            ))}
          </div>
        )}
      </aside>

      <ViewerPane meshJob={meshJob} fromPhoto={job?.source === "photo" && !job.demo} result={shown?.result ?? null} perLayer={perLayer} />

      {shown && s && (
        <aside className="panel results" aria-label="Model details">
          <dl>
            <div><dt>Bricks</dt><dd>{s.pieces.toLocaleString("en")}</dd></div>
            <div><dt>Size</dt><dd>{s.dimensions_cm.width} × {s.dimensions_cm.depth} × {s.dimensions_cm.height} cm<small>width × depth × height, without the top studs</small></dd></div>
            <div><dt>Connected</dt><dd className={s.single_connected ? "" : "bad"}>{s.single_connected ? "Yes, one piece" : `No, ${s.components} separate pieces`}</dd></div>
          </dl>
          <div className="downloads">
            <a className="button" href={fileUrl(shown.id, "model.ldr")} download>Building file (.ldr)</a>
            <a className="button" href={fileUrl(shown.id, "parts.csv")} download>Parts list (.csv)</a>
          </div>
          {shown.result.warnings.length > 0 && (
            <details open>
              <summary>Good to know ({shown.result.warnings.length})</summary>
              <ul>{shown.result.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
            </details>
          )}
          <p className="fine">The back of the object is a guess, because one photo cannot show it. If the model looks wrong, check “Original 3D shape” first.</p>
          <h2>Parts</h2>
          <table>
            <thead><tr><th>Color and part</th><th>LDraw no.</th><th>Count</th></tr></thead>
            <tbody>
              {s.parts.map((p) => (
                <tr key={`${p.part}-${p.color_code}`}>
                  <td><i style={{ background: p.hex }} />{p.name}<small>{p.color}{p.any_color > 0 && `, any color works for ${p.any_color}`}</small></td>
                  <td>{p.part}</td><td>{p.quantity}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </aside>
      )}
    </div>
  );
}
