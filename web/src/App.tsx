import { useEffect, useMemo, useState } from "react";
import { DEFAULTS } from "../../pipeline/options.ts";
import { ApiError, createJob, getConfig, getJob, getResult, rebuildJob } from "./api";
import { ResultPanel } from "./ResultPanel";
import { StartScreen } from "./StartScreen";
import type { Config, Job, Options, Result } from "./types";
import { ViewerPane } from "./ViewerPane";

const STEPS = ["Generating the 3D model", "Choosing colors", "Placing bricks"];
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
  const [highlight, setHighlight] = useState(false);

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

  const current = job?.id === jobId ? job : null;
  const failed = current?.state === "failed" ? current.error ?? "Something went wrong." : "";
  const busy = !!jobId && !error && !failed && shown?.id !== jobId;

  async function start(make: () => Promise<{ id: string }>) {
    setError("");
    setSending(true);
    try {
      const { id } = await make();
      setJobId(id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  }

  function reset() {
    history.replaceState(null, "", " ");
    setJobId(null);
    setJob(null);
    setShown(null);
    setPhoto(null);
    setError("");
    setHighlight(false);
    setOptions(DEFAULTS);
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
  const step = current?.step ?? 1;
  const working = !!shown || busy;
  return (
    <div className={`app${working ? " working" : ""}`}>
      <header>
        <span className="brand">Pic2Brick</span>
        {working && <button className="btn" onClick={reset}>New model</button>}
      </header>
      {working ? (
        <div className={`workspace${shown ? "" : " alone"}`}>
          <ViewerPane meshJob={shown?.id ?? (current?.mesh_ready ? current.id : null)} result={shown?.result ?? null} perLayer={perLayer}
            highlight={highlight}
            shapeNote={!job || job.source === "sample" ? "" : job.demo ? "This is a sample shape, not your photo."
              : "Made from your photo. The back is a guess, because one photo cannot show it."}
            progress={busy && (
              <div aria-live="polite">
                <p>{current ? STEPS[step - 1] : "Loading"}<small>Step {step} of {STEPS.length}</small></p>
                <progress max={1} value={current?.progress ?? 0} aria-label="Progress" />
                {current?.step === 1 && <small>{current.label}</small>}
              </div>
            )} />
          {shown && (
            <ResultPanel id={shown.id} result={shown.result} options={options} busy={busy || sending} error={error || failed}
              highlight={highlight} set={set} setHighlight={setHighlight}
              rebuild={() => start(() => rebuildJob(shown.id, options))} />
          )}
        </div>
      ) : (
        <StartScreen config={config} photo={photo} preview={preview} options={options} error={error || failed} sending={sending}
          retry={failed && current?.mesh_ready ? () => start(() => rebuildJob(current.id, options)) : undefined}
          choose={choose} set={set} make={() => start(() => createJob({ photo: photo! }, options))}
          trySample={(n) => start(() => createJob({ sample: n }, options))} />
      )}
    </div>
  );
}
