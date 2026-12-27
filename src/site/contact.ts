import { env } from "@/lib/env";

/** Who runs this site, as its settings say. Made up where they do not. */
export const contact: {
  name: string;
  email: string;
  phone: string;
  address: string;
} = {
  name: env.CONTACT_NAME ?? "Example Traders",
  email: env.CONTACT_EMAIL ?? "hello@example.com",
  phone: env.CONTACT_PHONE ?? "+91 00000 00000",
  address: env.CONTACT_ADDRESS ?? "1 Example Street, Example Town",
};
