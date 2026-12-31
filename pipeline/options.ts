/** The settings. The web page uses this file too, so it imports nothing but types. */
import type { PaletteName } from "./palette.ts";
import type { Up } from "./voxelize.ts";

/** Longest side in studs. The web page offers MIN_SIZE and up, the command line also takes smaller models. */
export const MIN_SIZE = 16, MAX_SIZE = 256;

export interface Options {
  size: number;     // longest side in studs
  hollow: boolean;
  shell: number;    // shell thickness in cells
  up: Up;
  yaw: number;      // degrees around the vertical axis
  palette: PaletteName;
  seed: number;
  symmetry: boolean; // make both halves of a nearly mirrored model equal, bricks included
  slopes: boolean;   // use slopes, plates and round parts where the shape asks for them
}
export const DEFAULTS: Options = { size: 64, hollow: false, shell: 2, up: "auto", yaw: 0, palette: "common", seed: 0, symmetry: true, slopes: true };
