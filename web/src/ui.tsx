import { ChevronDown } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

/** Small building blocks in the style of shadcn/ui, without its dependencies. */

export function Slider({ label, value, text, min, max, step = 1, onChange }:
  { label: string; value: number; text: string; min: number; max: number; step?: number; onChange: (n: number) => void }) {
  return (
    <label className="field">
      <span className="field-head">{label}<output>{text}</output></span>
      <Range label={label} value={value} min={min} max={max} step={step} onChange={onChange} />
    </label>
  );
}

export function Range({ label, value, min, max, step = 1, onChange }:
  { label: string; value: number; min: number; max: number; step?: number; onChange: (n: number) => void }) {
  const fill = max > min ? ((value - min) / (max - min)) * 100 : 100;
  return (
    <input type="range" aria-label={label} min={min} max={max} step={step} value={value}
      style={{ "--fill": `${fill}%` } as CSSProperties} onChange={(e) => onChange(+e.target.value)} />
  );
}

export function Switch({ label, hint, checked, onChange }:
  { label: string; hint?: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="switch">
      <span>{label}{hint && <small>{hint}</small>}</span>
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <details className="section">
      <summary>{title}{count !== undefined && <span className="count">{count}</span>}<ChevronDown size={16} aria-hidden /></summary>
      <div className="section-body">{children}</div>
    </details>
  );
}
