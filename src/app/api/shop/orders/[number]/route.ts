import { tenantRoute } from "@/lib/tenant-route";
import { getOrder, parseOrderNumber } from "@/shop/queries";

export const GET = tenantRoute<{ number: string }>(
  "viewer",
  async ({ tx, params }) => {
    const number = parseOrderNumber(params.number);
    return number === null ? null : getOrder(tx, number);
  },
);
