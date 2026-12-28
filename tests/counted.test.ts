import { randomUUID } from "node:crypto";
import { beforeEach, expect, test } from "vitest";
import { clearPlaces, notSince, takePlaces } from "@/lib/counted";
import { owner } from "./helpers/db";

const DAY = 86_400_000;
// Far ahead: the sign-in library deletes counts from more than a day ago, and
// other test files that run beside this one make it do so.
const now = new Date("2100-01-01T12:00:00Z");
/** Its own for each test, all in one database. */
let key = "";
beforeEach(() => {
  key = `test-${randomUUID()}`;
});
const rows = async () =>
  (
    await owner.query(
      "select key, count, last_request from auth.rate_limit where key like $1 || '%' order by key",
      [key],
    )
  ).rows;

test("the last place goes to one of ten at the same moment", async () => {
  const got = await Promise.all(
    Array.from({ length: 10 }, () => takePlaces([{ key, most: 3 }], DAY, now)),
  );
  expect(got.filter(Boolean)).toHaveLength(3);
  expect(await rows()).toMatchObject([{ count: 3 }]);
});

test("one full key takes no place under the other", async () => {
  // The free one comes first in the order of the keys, so its place is taken
  // and has to be given back.
  const [free, full] = [`${key}-a`, `${key}-b`];
  await takePlaces([{ key: full, most: 1 }], DAY, now);
  expect(
    await takePlaces(
      [
        { key: free, most: 1 },
        { key: full, most: 1 },
      ],
      DAY,
      now,
    ),
  ).toBe(false);
  expect(await takePlaces([{ key: free, most: 1 }], DAY, now)).toBe(true);
});

test("calls that name the same keys in another order do not block each other", async () => {
  const places = [
    { key: `${key}-a`, most: 20 },
    { key: `${key}-b`, most: 20 },
  ];
  const got = await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      takePlaces(i % 2 ? places : places.toReversed(), DAY, now),
    ),
  );
  expect(got).toEqual(Array(20).fill(true));
  expect(await rows()).toMatchObject([{ count: 20 }, { count: 20 }]);
});

test("the next stretch begins empty", async () => {
  await takePlaces([{ key, most: 1 }], DAY, now);
  expect(await takePlaces([{ key, most: 1 }], DAY, now)).toBe(false);
  expect(await takePlaces([{ key, most: 1 }], DAY, new Date(+now + DAY))).toBe(
    true,
  );
});

test("a count bears the time of its last place, by which the library deletes it", async () => {
  const later = new Date(+now + 60_000);
  await takePlaces([{ key, most: 2 }], DAY, now);
  await takePlaces([{ key, most: 2 }], DAY, later);
  expect(await rows()).toEqual([
    {
      key: `${key}:${Math.floor(+now / DAY)}`,
      count: 2,
      last_request: String(+later),
    },
  ]);
});

test("cleared places are free again, those of another key are not", async () => {
  const other = `${key}-other`;
  await takePlaces([{ key, most: 1 }], DAY, now);
  await takePlaces([{ key: other, most: 1 }], DAY, now);
  await clearPlaces(key, DAY, now);
  expect(await takePlaces([{ key: other, most: 1 }], DAY, now)).toBe(false);
  expect(await takePlaces([{ key, most: 1 }], DAY, now)).toBe(true);
});

test("a failure says why, without the key it was about", async () => {
  // Postgres takes no zero byte in a text.
  const bad = `${key}\0`;
  for (const failing of [
    () => takePlaces([{ key: bad, most: 1 }], DAY, now),
    () => clearPlaces(bad, DAY, now),
  ]) {
    const error = await failing().then(
      () => null,
      (e: Error) => e,
    );
    expect(error?.message).toMatch(/invalid byte sequence/);
    expect(error?.message).not.toContain(key);
    expect(error?.cause).toBeUndefined();
  }
});

test("once in this much time: of ten at the same moment one gets the yes, and a no does not put the next one off", async () => {
  const HOUR = 3_600_000;
  const at = (minutes: number) =>
    notSince(key, HOUR, new Date(+now + minutes * 60_000));
  const got = await Promise.all(Array.from({ length: 10 }, () => at(0)));
  expect(got.filter(Boolean)).toHaveLength(1);
  expect(await at(59)).toBe(false);
  expect(await at(60)).toBe(true);
  // It counts from that yes.
  expect(await at(119)).toBe(false);
  expect(await at(120)).toBe(true);
});
