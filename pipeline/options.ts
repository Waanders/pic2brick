/** The settings. The web page uses this file too, so it only imports types. */
import type { PaletteName } from "./palette.ts";
import type { Up } from "./voxelize.ts";

export interface Options {
  size: number;     // longest side in studs
  hollow: boolean;
  shell: number;    // shell thickness in cells
  up: Up;
  yaw: number;      // degrees around the vertical axis
  palette: PaletteName;
  seed: number;
}
export const DEFAULTS: Options = { size: 32, hollow: false, shell: 2, up: "auto", yaw: 0, palette: "common", seed: 0 };
