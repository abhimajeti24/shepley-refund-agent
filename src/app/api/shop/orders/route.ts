import { tenantRoute } from "@/lib/tenant-route";
import { listOrders, parseOrderNumber } from "@/shop/queries";

export const GET = tenantRoute("viewer", async ({ tx, req }) => {
  const query = new URL(req.url).searchParams;
  const asked = query.get("cursor");
  const cursor = asked === null ? undefined : parseOrderNumber(asked);
  if (cursor === null) return null;
  const limit = Math.min(Number(query.get("limit")) || 50, 100);
  return listOrders(tx, { cursor, limit: limit >= 1 ? Math.floor(limit) : 50 });
});
