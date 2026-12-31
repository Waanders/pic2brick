import { MAX_SIZE, MIN_SIZE } from "../../pipeline/options.ts";
import type { Options } from "./types";
import { Slider, Switch } from "./ui";

export function SizeFields({ options, set }: { options: Options; set: (o: Partial<Options>) => void }) {
  return (
    <>
      <Slider label="Longest side" text={`${options.size} studs, ${(options.size * 0.8).toFixed(1)} cm`}
        min={MIN_SIZE} max={MAX_SIZE} value={options.size} onChange={(size) => set({ size })} />
      <Switch label="Hollow inside" hint="Uses fewer bricks" checked={options.hollow} onChange={(hollow) => set({ hollow })} />
      {options.hollow && (
        <Slider label="Wall thickness" text={options.shell === 1 ? "1 stud" : `${options.shell} studs`}
          min={1} max={6} value={options.shell} onChange={(shell) => set({ shell })} />
      )}
    </>
  );
}
