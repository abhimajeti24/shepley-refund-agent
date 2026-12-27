import { passkeyClient } from "@better-auth/passkey/client";
import {
  magicLinkClient,
  organizationClient,
} from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import type { review } from "@/review/plugin";

export const authClient = createAuthClient({
  plugins: [
    magicLinkClient(),
    organizationClient(),
    passkeyClient(),
    // Only its types: nothing of the plugin itself reaches the browser.
    { id: "review", $InferServerPlugin: {} as ReturnType<typeof review> },
  ],
});
