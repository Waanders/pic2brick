import { SHAPES } from "../pipeline/shapes.ts";
import { guarantees, SMALL } from "./guarantees.ts";

for (const name of Object.keys(SHAPES)) guarantees(name, SMALL);
guarantees("sphere", [[64, true]]);
guarantees("tee", [[256, false]]); // the largest size, on a shape with little volume
