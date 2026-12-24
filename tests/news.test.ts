import { expect, test } from "vitest";
import { pace } from "@/components/use-news";

const s = 1_000;
const min = 60 * s;

test("asks fast for two minutes, then every 30 seconds, and stops after fifteen minutes", () => {
  const at = (since: number) => [pace(since, 3 * s), pace(since, 2 * s)];
  expect(at(0)).toEqual([3 * s, 2 * s]);
  expect(at(2 * min - 1)).toEqual([3 * s, 2 * s]);
  expect(at(2 * min)).toEqual([30 * s, 30 * s]);
  expect(at(15 * min - 1)).toEqual([30 * s, 30 * s]);
  expect(at(15 * min)).toEqual([null, null]);
  expect(at(24 * 60 * min)).toEqual([null, null]);
});
