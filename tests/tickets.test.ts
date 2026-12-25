import { expect, test } from "vitest";
import { TicketForm, ticketLimits } from "@/api/tickets";

const plain = {
  from: "kim@example.com",
  subject: "Torn hat",
  message: "It came torn.\nOrder 10001.",
};
const takes = (body: unknown) => TicketForm.safeParse(body).success;

test("the bounds are the ones the docs give", () =>
  expect(ticketLimits).toEqual({
    from: 254,
    subject: 200,
    message: 10_000,
    idempotencyKey: 200,
    bodyBytes: 65_536,
  }));

test("a plain ticket is taken as it is", () =>
  expect(TicketForm.parse(plain)).toEqual(plain));

test("white space around the address and the subject is taken off, the message stays", () =>
  expect(
    TicketForm.parse({
      from: " kim@example.com\n",
      subject: "\t Torn hat ",
      message: "  It came torn.\n",
    }),
  ).toEqual({
    from: "kim@example.com",
    subject: "Torn hat",
    message: "  It came torn.\n",
  }));

/** An address of this many characters. */
const address = (length: number) => "@example.com".padStart(length, "k");

test.each([
  ["from", address(254), address(255)],
  ["subject", "s".repeat(200), "s".repeat(201)],
  ["message", "m".repeat(10_000), "m".repeat(10_001)],
] as const)("%s: as long as it may be, and one more", (field, longest, over) => {
  expect(takes({ ...plain, [field]: longest })).toBe(true);
  expect(takes({ ...plain, [field]: over })).toBe(false);
});

test.each([
  ["a list", [plain]],
  ["nothing", null],
  ["text", "Torn hat"],
  ["a number as subject", { ...plain, subject: 7 }],
  // Postgres cannot store it.
  ["a NUL in the subject", { ...plain, subject: "Torn\0hat" }],
  ["a NUL in the message", { ...plain, message: "Torn\0hat" }],
  ["a NUL in the address", { ...plain, from: "kim\0@example.com" }],
  // Postgres would store another character, so its repeat would not match.
  ["half an emoji in the subject", { ...plain, subject: "Torn \ud83d" }],
  ["half an emoji in the message", { ...plain, message: "\ude00 torn" }],
  ["a field it does not know", { ...plain, priority: "high" }],
  ["no message", { from: plain.from, subject: plain.subject }],
  ["an empty message", { ...plain, message: "" }],
  ["a subject of spaces", { ...plain, subject: "   " }],
  ["an address without @", { ...plain, from: "kim.example.com" }],
  ["a name with the address", { ...plain, from: "Kim <kim@example.com>" }],
  ["two addresses", { ...plain, from: "kim@example.com,bo@example.com" }],
])("refuses %s", (_, body) => expect(takes(body)).toBe(false));

test.each([
  ["a whole emoji", { ...plain, message: "Torn \u{1f622}" }],
  ["an unusual address", { ...plain, from: "kim+a&b=c#1@shop.example.com" }],
])("takes %s", (_, body) => expect(takes(body)).toBe(true));
