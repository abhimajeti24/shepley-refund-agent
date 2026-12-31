import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";

// Column names follow Better Auth 1.7.31. After changing its plugins, compare with
// pnpm dlx auth@1.7.31 generate --config ./src/auth/server.ts --output ./.local/generated.ts -y

/** Sign-in data lives apart from shop data, and only `shepley_auth` can reach it. */
export const auth = pgSchema("auth");

const at = (name: string) => timestamp(name, { withTimezone: true });
const userId = (name = "user_id") =>
  text(name)
    .notNull()
    .references(() => user.id, { onDelete: "cascade" });
const organizationId = () =>
  text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" });
const role = () => text("role", { enum: ["viewer", "approver", "admin"] });

export const user = auth.table("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  /** Opened a shop with one press and never signed up: deleted a day later. */
  guest: boolean("guest").notNull().default(false),
  createdAt: at("created_at").notNull().defaultNow(),
  updatedAt: at("updated_at").notNull().defaultNow(),
});

export const session = auth.table(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: at("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: userId(),
    activeOrganizationId: text("active_organization_id"),
  },
  (t) => [index("session_user_id_idx").on(t.userId)],
);

/** A workspace. "Organization" is Better Auth's word for it. */
export const organization = auth.table("organization", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  logo: text("logo"),
  createdAt: at("created_at").notNull(),
  metadata: text("metadata"),
});

export const account = auth.table(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: userId(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: at("access_token_expires_at"),
    refreshTokenExpiresAt: at("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [index("account_user_id_idx").on(t.userId)],
);

export const verification = auth.table(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: at("expires_at").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)],
);

export const member = auth.table(
  "member",
  {
    id: text("id").primaryKey(),
    organizationId: organizationId(),
    userId: userId(),
    role: role().notNull(),
    /** Wants a mail when a case waits. Better Auth does not know it: the default fills it in. */
    askMail: boolean("ask_mail").notNull().default(true),
    createdAt: at("created_at").notNull(),
  },
  (t) => [
    unique("member_once").on(t.organizationId, t.userId),
    // One workspace per person, until there is a way to switch between them.
    uniqueIndex("member_one_workspace").on(t.userId),
    check("member_role", sql`${t.role} in ('viewer', 'approver', 'admin')`),
  ],
);

/**
 * Who worked in the workspace of a store and is gone, with their account. What
 * they decided holds only their id, and the shop has to know who approved a
 * refund. It goes with the workspace.
 */
export const former = auth.table(
  "former",
  {
    organizationId: organizationId(),
    /** Of an account that is deleted, so it leads to nothing. */
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    leftAt: at("left_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.userId] })],
);

export const invitation = auth.table(
  "invitation",
  {
    id: text("id").primaryKey(),
    organizationId: organizationId(),
    email: text("email").notNull(),
    role: role().notNull(),
    status: text("status").notNull().default("pending"),
    expiresAt: at("expires_at").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
    inviterId: userId("inviter_id"),
  },
  (t) => [
    index("invitation_organization_id_idx").on(t.organizationId),
    index("invitation_email_idx").on(t.email),
    check("invitation_role", sql`${t.role} in ('viewer', 'approver', 'admin')`),
  ],
);

/**
 * Who may get a sign-in link without having an account yet, and for some also
 * the Shopify store whose workspace they open or join, and as what. Only
 * `pnpm invite` adds to it, and `openStore` deletes the one it lets in. The
 * library's `invitation` above never says who may.
 */
export const invite = auth.table(
  "invite",
  {
    email: text("email").primaryKey(),
    store: text("store"),
    role: role(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  // One spelling of an address, the one it is looked up in.
  (t) => [
    check("invite_lower", sql`${t.email} = lower(${t.email})`),
    check(
      "invite_store",
      sql`${t.store} = lower(${t.store}) and ${t.store} like '%.myshopify.com'`,
    ),
    check("invite_role", sql`${t.role} in ('viewer', 'approver', 'admin')`),
    check("invite_whole", sql`(${t.store} is null) = (${t.role} is null)`),
  ],
);

export const passkey = auth.table(
  "passkey",
  {
    id: text("id").primaryKey(),
    name: text("name"),
    publicKey: text("public_key").notNull(),
    userId: userId(),
    credentialID: text("credential_id").notNull().unique(),
    counter: integer("counter").notNull(),
    deviceType: text("device_type").notNull(),
    backedUp: boolean("backed_up").notNull(),
    transports: text("transports"),
    createdAt: at("created_at"),
    aaguid: text("aaguid"),
  },
  (t) => [index("passkey_user_id_idx").on(t.userId)],
);

/**
 * A key for a shop's own system. Only its hash is stored. Looked up before the
 * workspace is known, so it lives here: every other query names the workspace.
 */
export const apiKey = auth.table(
  "api_key",
  {
    id: text("id").primaryKey(),
    organizationId: organizationId(),
    name: text("name").notNull(),
    /** Its first 12 characters, to tell one key from another. */
    prefix: text("prefix").notNull(),
    hash: text("hash").notNull().unique(),
    /**
     * Whose key it is. It points at nobody, so it stays when they go: the key
     * goes on, and the shop has to find it. Null for who went before that.
     */
    createdBy: text("created_by"),
    createdAt: at("created_at").notNull().defaultNow(),
    lastUsedAt: at("last_used_at"),
    revokedAt: at("revoked_at"),
    /** The minute being counted, and the requests in it. */
    windowStart: at("window_start").notNull().defaultNow(),
    windowCount: integer("window_count").notNull().default(0),
  },
  (t) => [index("api_key_organization_id_idx").on(t.organizationId)],
);

/**
 * What is left to do once a shop is gone, or the words of a customer, written
 * down before the transaction that deletes them ends: the hooks the runs wait on,
 * the runs whose stored data goes, and the subscription to cancel. It names no
 * person and points at nothing, so nothing takes it along.
 */
export const closing = auth.table("closing", {
  id: text("id").primaryKey(),
  hooks: jsonb("hooks").$type<string[]>().notNull(),
  runIds: jsonb("run_ids").$type<string[]>().notNull(),
  /** Razorpay's id of it, when one went on. */
  subscriptionId: text("subscription_id"),
  /** Whether that one was made with live keys. Only live keys can cancel it then. */
  subscriptionLive: boolean("subscription_live").notNull().default(false),
  /** When it was written down, and from then on when a sweep last took it. */
  triedAt: at("tried_at").notNull().defaultNow(),
});

/**
 * What Razorpay last said about a workspace's subscription to Team. Only the
 * status says which plan holds: one that was cancelled can keep an end in the
 * future. Nothing about the person who pays is kept.
 */
export const subscription = auth.table(
  "subscription",
  {
    /** Razorpay's own id. */
    id: text("id").primaryKey(),
    organizationId: organizationId(),
    /** Razorpay's own word. A new one may appear, so nothing checks it. */
    status: text("status").notNull(),
    /** The end of the month that was paid. */
    currentEnd: at("current_end"),
    /** Razorpay's page to pay on. */
    url: text("url").notNull(),
    /**
     * Written down before Razorpay is asked to end it with the paid month, as
     * the answer can be lost and no later one says that it will end.
     */
    cancelAskedAt: at("cancel_asked_at"),
    /** When Razorpay was known to have said yes to that. */
    cancelKnownAt: at("cancel_known_at"),
    /**
     * Whether it was made with live keys. One of the test, which nobody paid
     * for, counts for nothing once payments are real, and the other way round.
     */
    live: boolean("live").notNull().default(false),
    /** When Razorpay was asked for what stands here, by this database's clock. */
    checkedAt: at("checked_at").notNull().defaultNow(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("subscription_organization_id_idx").on(t.organizationId),
    // One at a time that has not ended, of the test and of live payments each.
    uniqueIndex("subscription_one_going_on")
      .on(t.organizationId, t.live)
      .where(sql`${t.status} not in ('cancelled', 'completed', 'expired')`),
  ],
);

export const rateLimit = auth.table("rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});
