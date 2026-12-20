import { tenantRoute } from "@/lib/tenant-route";
import { getCustomer } from "@/shop/queries";

export const GET = tenantRoute<{ id: string }>("viewer", ({ tx, params }) =>
  getCustomer(tx, params.id),
);
