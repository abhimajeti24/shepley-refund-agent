import { apiCase } from "@/api/cases";
import { ApiError, keyRoute } from "@/api/route";
import { withWorkspace } from "@/db/client";

export const GET = keyRoute<{ id: string }>(async ({ shop, params }) => {
  // Postgres cannot be asked about a NUL: no case has one in its id.
  const found = params.id.includes("\0")
    ? null
    : await withWorkspace(shop.workspaceId, (tx) => apiCase(tx, params.id));
  if (!found) throw new ApiError("not_found");
  return Response.json(found);
});
