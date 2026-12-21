import { expect, test } from "vitest";
import { safeReturnPath } from "@/lib/return-path";

test.each([
  ["/shop/10482", "/shop/10482"],
  ["/shop?cursor=10433", "/shop?cursor=10433"],
  ["//evil.test", "/asks"],
  ["/\\evil.test", "/asks"],
  ["/\t/evil.test", "/asks"],
  ["/.//evil.test", "/asks"],
  ["https://evil.test", "/asks"],
  ["javascript:alert(1)", "/asks"],
  ["", "/asks"],
  [null, "/asks"],
])("return path %j", (input, out) => expect(safeReturnPath(input)).toBe(out));
