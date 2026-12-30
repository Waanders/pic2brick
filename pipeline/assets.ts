import { readFileSync } from "node:fs";

const url = (name: string) => new URL(`../assets/${name}`, import.meta.url);
export const readText = (name: string) => readFileSync(url(name), "utf8");
export const readBytes = (name: string) => new Uint8Array(readFileSync(url(name)));
