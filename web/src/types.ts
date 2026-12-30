export interface Brick {
  x: number; y: number; z: number; w: number; d: number;
  part: string; color: number; interior: boolean; support: boolean;
}
export interface PartRow {
  part: string; name: string; color_code: number; color: string; hex: string; quantity: number; any_color: number;
}
export interface Options { size: number; hollow: boolean; shell: number; up: string; yaw: number }
export interface Result {
  shape: [number, number, number];
  mesh_to_grid: number[][];
  colors: { code: number; name: string; hex: string }[];
  bricks: Brick[];
  warnings: string[];
  options: Options;
  stats: {
    pieces: number; layers: number;
    dimensions_cm: { width: number; depth: number; height: number };
    parts: PartRow[];
    single_connected: boolean; components: number; stable: boolean;
    repair: { weak_after: number };
  };
}
export interface Job {
  id: string; state: "queued" | "running" | "done" | "failed";
  step: number; label: string; progress: number; error: string | null;
  mesh_ready: boolean; source: "photo" | "sample"; demo: boolean; options: Options;
}
export interface Config { provider: string; demo: boolean; samples: string[] }
