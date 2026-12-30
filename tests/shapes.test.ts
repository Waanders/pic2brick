import { SHAPES } from "../pipeline/shapes.ts";
import { guarantees, SMALL } from "./guarantees.ts";

for (const name of Object.keys(SHAPES)) guarantees(name, SMALL);
guarantees("sphere", [[64, true]]);
