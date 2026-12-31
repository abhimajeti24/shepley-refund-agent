import { test } from "vitest";
import { tryStore } from "../helpers/real-store";

// Asks a development store that a person owns. tests/real-store.test.ts tries the
// same with the stand-in, and holds that nothing about a person is printed, and
// that nothing is written without the switch.
test("a real store answers in the form that the app expects", () =>
  tryStore((line) => console.log(line)));
