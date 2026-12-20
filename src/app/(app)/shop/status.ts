import type { OrderRow } from "@/shop/queries";

export const statusWords: Record<OrderRow["status"], string> = {
  processing: "Being packed",
  in_transit: "On its way",
  delivered: "Delivered",
  cancelled: "Cancelled",
};
