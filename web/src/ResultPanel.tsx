import { CircleAlert, Download, ShoppingCart } from "lucide-react";
import { fileUrl } from "./api";
import { SizeFields } from "./SizeFields";
import type { Options, Result } from "./types";
import { Section, Slider, Switch } from "./ui";

const UPS: [Options["up"], string][] = [["auto", "As delivered"], ["x", "+X"], ["-x", "−X"], ["y", "+Y"], ["-y", "−Y"], ["z", "+Z"], ["-z", "−Z"]];

interface Props {
  id: string; result: Result; options: Options; busy: boolean; error: string; highlight: boolean;
  set: (o: Partial<Options>) => void; rebuild: () => void; setHighlight: (on: boolean) => void;
}

export function ResultPanel({ id, result, options, busy, error, highlight, set, rebuild, setHighlight }: Props) {
  const s = result.stats, d = s.dimensions_cm, weak = s.repair.weak_after;
  const connected = !s.single_connected ? `No, ${s.components} loose pieces`
    : weak ? `Yes, with ${weak} weak ${weak === 1 ? "spot" : "spots"}` : "Yes";
  return (
    <aside className="panel" aria-label="Model details">
      <h1>{s.pieces.toLocaleString("en")} bricks</h1>
      <dl>
        <div><dt>Size</dt><dd>{d.width} × {d.depth} × {d.height} cm</dd></div>
        <div><dt>Holds together</dt><dd className={s.single_connected && !weak ? "" : "warn"}>{connected}</dd></div>
        <div><dt>Stands up</dt><dd className={s.stable ? "" : "warn"}>{s.stable ? "Yes" : "May tip over"}</dd></div>
        {s.symmetry && <div><dt>Mirrored</dt><dd>{Math.round(100 * s.symmetry.twins)}% of the bricks</dd></div>}
      </dl>
      <div className="downloads">
        <a className="btn primary large" href={fileUrl(id, "model.ldr")} download><Download size={16} aria-hidden />Building file</a>
        <a className="btn large" href={fileUrl(id, "parts.csv")} download><Download size={16} aria-hidden />Parts list</a>
        <a className="btn large" href={fileUrl(id, "wanted.xml")} download><ShoppingCart size={16} aria-hidden />Order list for BrickLink</a>
        <small>To order the bricks, upload the order list at bricklink.com under Wanted, Upload. Nothing is ordered from here.</small>
      </div>
      {error && <p className="alert bad" role="alert"><CircleAlert size={16} aria-hidden />{error}</p>}

      <div className="sections">
        <Section title="Parts" count={s.parts.length}>
          <ul className="parts">
            {s.parts.map((p) => (
              <li key={`${p.part}-${p.color_code}`}>
                <i style={{ background: p.hex }} />
                <span>{p.name}<small>{p.color}, no. {p.part}{p.any_color > 0 && <><br />Any color works for {p.any_color}</>}</small></span>
                <b>{p.quantity}</b>
              </li>
            ))}
          </ul>
        </Section>
        {result.warnings.length > 0 && (
          <Section title="Building notes" count={result.warnings.length}>
            <ul className="notes">{result.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
            {result.bricks.some((b) => b.support) && <Switch label="Highlight added bricks" checked={highlight} onChange={setHighlight} />}
          </Section>
        )}
        <Section title="Adjust">
          <fieldset disabled={busy}>
            <SizeFields options={options} set={set} />
            <Slider label="Turn" text={`${options.yaw}°`} min={-180} max={180} step={5} value={options.yaw} onChange={(yaw) => set({ yaw })} />
            <label className="select">Side that points up
              <select value={options.up} onChange={(e) => set({ up: e.target.value as Options["up"] })}>{UPS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
            </label>
            <Switch label="Mirror the two halves" hint="When the shape is nearly the same left and right" checked={options.symmetry} onChange={(symmetry) => set({ symmetry })} />
            <Switch label="Slopes, plates and round parts" hint="Smoother, with more kinds of parts" checked={options.slopes} onChange={(slopes) => set({ slopes })} />
            <button className="btn large" onClick={rebuild}>Rebuild</button>
            <small>Keeps the same 3D shape, so it costs nothing.</small>
          </fieldset>
        </Section>
      </div>
    </aside>
  );
}
