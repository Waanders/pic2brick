import { CircleAlert, ImageUp } from "lucide-react";
import { useRef, useState } from "react";
import { SizeFields } from "./SizeFields";
import type { Config, Options } from "./types";

interface Props {
  config: Config | null; photo: File | null; preview: string; options: Options; error: string; sending: boolean;
  /** Set when placing bricks failed after the 3D shape was made: build again from that shape, without paying for it twice. */
  retry?: () => void;
  choose: (f?: File) => void; set: (o: Partial<Options>) => void; make: () => void; trySample: (name: string) => void;
}

export function StartScreen({ config, photo, preview, options, error, sending, retry, choose, set, make, trySample }: Props) {
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  return (
    <main className="start">
      <div className="intro">
        <h1>Turn a photo into a brick model</h1>
        <p>LEGO-compatible, and ready to build.</p>
      </div>

      <button className={`drop${dragging ? " over" : ""}`} onClick={() => picker.current!.click()}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); choose(e.dataTransfer.files[0]); }}>
        {preview ? <img src={preview} alt="Your photo" /> : <span className="drop-icon"><ImageUp size={20} aria-hidden /></span>}
        <span>{photo ? "Choose another photo" : "Choose a photo or drop it here"}</span>
        {!photo && <small>Plain background, whole object in view</small>}
      </button>
      <input ref={picker} type="file" accept="image/jpeg,image/png,image/webp" hidden aria-label="Photo"
        onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ""; }} />

      <fieldset disabled={sending}>
        <SizeFields options={options} set={set} />
        <button className="btn primary large" disabled={!photo} onClick={make}>{sending ? "Uploading" : "Make brick model"}</button>
      </fieldset>

      {error && <p className="alert bad" role="alert"><CircleAlert size={16} aria-hidden />{error}</p>}
      {retry && <button className="btn large" disabled={sending} onClick={retry}>Try again with the same 3D shape</button>}
      {config?.demo && (
        <p className="alert"><CircleAlert size={16} aria-hidden />Demo mode: no 3D service is connected, so your photo is not used. You get a sample model instead.</p>
      )}

      {config && (
        <div className="samples">
          <span>Or try a sample</span>
          <div>{config.samples.map((n) => <button key={n} className="btn" disabled={sending} onClick={() => trySample(n)}>{n}</button>)}</div>
        </div>
      )}
    </main>
  );
}
