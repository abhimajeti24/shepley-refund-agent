import { expect, test } from "vitest";
import { safeReturnPath } from "@/lib/return-path";

test.each([
  ["/shop/10482", "/shop/10482"],
  ["/shop?cursor=10433", "/shop?cursor=10433"],
  ["//evil.test", "/shop"],
  ["/\\evil.test", "/shop"],
  ["/\t/evil.test", "/shop"],
  ["/.//evil.test", "/shop"],
  ["https://evil.test", "/shop"],
  ["javascript:alert(1)", "/shop"],
  ["", "/shop"],
  [null, "/shop"],
])("return path %j", (input, out) => expect(safeReturnPath(input)).toBe(out));
