import { guarantees, SMALL } from "./guarantees.ts";
import { SAMPLE_NAMES } from "./helpers.ts";

for (const name of SAMPLE_NAMES) guarantees(name, SMALL);
guarantees("robot", [[64, false]]);
guarantees("avocado", [[48, true]]);
guarantees("duck", [[128, true]]);
