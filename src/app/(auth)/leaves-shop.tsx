import { guestLimits } from "@/guest/limits";

/**
 * For a guest, on every page that can sign them in. Their cookie is replaced
 * then, and nothing leads back to the shop.
 */
export const LeavesShop = () => (
  <p className="mt-3">
    Your guest shop closes by itself after {guestLimits.hours} hours. Signing in
    here leaves it.
  </p>
);
