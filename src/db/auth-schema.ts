import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  foreignKey,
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

/** The keys that sign the tokens of AI apps. The library encrypts the private one. */
export const jwks = auth.table("jwks", {
  id: text("id").primaryKey(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
  createdAt: at("created_at").notNull(),
  expiresAt: at("expires_at"),
  alg: text("alg"),
  crv: text("crv"),
});

/**
 * An AI app that asked to be connected, as its own document describes it. Its id
 * is the address of that document. A row says nothing about whether anybody
 * agreed: `daily` deletes those that nobody did.
 */
export const oauthClient = auth.table("oauth_client", {
  id: text("id").primaryKey(),
  clientId: text("client_id").notNull().unique(),
  clientSecret: text("client_secret"),
  clientDiscoveryId: text("client_discovery_id"),
  disabled: boolean("disabled").default(false),
  skipConsent: boolean("skip_consent"),
  enableEndSession: boolean("enable_end_session"),
  subjectType: text("subject_type"),
  scopes: text("scopes").array(),
  clientCredentialsScopes: text("client_credentials_scopes").array(),
  /** Always null: no person registers an app here. */
  userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
  createdAt: at("created_at"),
  /** When its document was last read, so also when it was last used. */
  updatedAt: at("updated_at"),
  name: text("name"),
  uri: text("uri"),
  icon: text("icon"),
  contacts: text("contacts").array(),
  tos: text("tos"),
  policy: text("policy"),
  softwareId: text("software_id"),
  softwareVersion: text("software_version"),
  softwareStatement: text("software_statement"),
  redirectUris: text("redirect_uris").array().notNull(),
  postLogoutRedirectUris: text("post_logout_redirect_uris").array(),
  backchannelLogoutUri: text("backchannel_logout_uri"),
  backchannelLogoutSessionRequired: boolean(
    "backchannel_logout_session_required",
  ),
  tokenEndpointAuthMethod: text("token_endpoint_auth_method"),
  applicationType: text("application_type"),
  jwks: text("jwks"),
  jwksUri: text("jwks_uri"),
  grantTypes: text("grant_types").array(),
  responseTypes: text("response_types").array(),
  requirePKCE: boolean("require_pkce"),
  dpopBoundAccessTokens: boolean("dpop_bound_access_tokens").default(false),
  referenceId: text("reference_id"),
  metadata: jsonb("metadata"),
});

/** What a token can be made for. There is one: `/mcp` at the address of the site. */
export const oauthResource = auth.table("oauth_resource", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull().unique(),
  name: text("name").notNull(),
  accessTokenTtl: integer("access_token_ttl"),
  refreshTokenTtl: integer("refresh_token_ttl"),
  signingAlgorithm: text("signing_algorithm"),
  signingKeyId: text("signing_key_id"),
  allowedScopes: text("allowed_scopes").array(),
  customClaims: jsonb("custom_claims"),
  dpopBoundAccessTokensRequired: boolean(
    "dpop_bound_access_tokens_required",
  ).default(false),
  disabled: boolean("disabled").default(false),
  createdAt: at("created_at"),
  updatedAt: at("updated_at"),
  policyVersion: integer("policy_version").default(1),
  metadata: jsonb("metadata"),
});

export const oauthClientResource = auth.table(
  "oauth_client_resource",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    resourceId: text("resource_id")
      .notNull()
      .references(() => oauthResource.identifier, { onDelete: "cascade" }),
    metadata: jsonb("metadata"),
    createdAt: at("created_at"),
  },
  (t) => [
    unique("oauth_client_resource_once").on(t.clientId, t.resourceId),
    index("oauth_client_resource_resource_id_idx").on(t.resourceId),
  ],
);

/**
 * A person agreed that this app reads their workspace. Deleting the row ends the
 * connection: its tokens go with it, and every call to `/mcp` looks for the row.
 */
export const oauthConsent = auth.table(
  "oauth_consent",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId),
    userId: userId(),
    referenceId: text("reference_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    scopes: text("scopes").array().notNull(),
    createdAt: at("created_at").notNull(),
    updatedAt: at("updated_at").notNull(),
    /** The day of its last call. The library does not know this column. */
    lastUsedOn: date("last_used_on"),
  },
  (t) => [
    // One agreement for a person and an app. The tokens below point at it.
    unique("oauth_consent_once").on(t.clientId, t.userId),
    index("oauth_consent_user_id_idx").on(t.userId),
  ],
);

/**
 * Ends with the agreement: nothing that is stored outlives it. A signed token is
 * not stored and is good for its hour, and an app that asked for no longer can
 * still get one for a code from just before the end. Only the look at the
 * agreement on every call of /mcp stops those.
 */
const ofConsent = (
  name: string,
  t: Record<"clientId" | "userId", AnyPgColumn>,
) =>
  foreignKey({
    name,
    columns: [t.clientId, t.userId],
    foreignColumns: [oauthConsent.clientId, oauthConsent.userId],
  }).onDelete("cascade");
const sessionId = () =>
  text("session_id").references(() => session.id, { onDelete: "set null" });

/** What an app gets a new access token with. Only its hash is stored. */
export const oauthRefreshToken = auth.table(
  "oauth_refresh_token",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    clientId: text("client_id").notNull(),
    sessionId: sessionId(),
    userId: text("user_id").notNull(),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    expiresAt: at("expires_at").notNull(),
    createdAt: at("created_at").notNull(),
    revoked: at("revoked"),
    rotatedAt: at("rotated_at"),
    /** Encrypted. For the few seconds in which an app may ask once more. */
    rotationReplayResponse: text("rotation_replay_response"),
    rotationReplayExpiresAt: at("rotation_replay_expires_at"),
    authTime: at("auth_time"),
    confirmation: jsonb("confirmation"),
    scopes: text("scopes").array().notNull(),
  },
  (t) => [
    ofConsent("oauth_refresh_token_consent_fk", t),
    index("oauth_refresh_token_consent_idx").on(t.userId, t.clientId),
    index("oauth_refresh_token_session_id_idx").on(t.sessionId),
    index("oauth_refresh_token_code_idx").on(t.authorizationCodeId),
  ],
);

/**
 * The library writes a row here only for a token that is made for nothing in
 * particular. Tokens for `/mcp` are signed instead, and stored nowhere.
 */
export const oauthAccessToken = auth.table(
  "oauth_access_token",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    clientId: text("client_id").notNull(),
    sessionId: sessionId(),
    userId: text("user_id"),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    refreshId: text("refresh_id").references(() => oauthRefreshToken.id, {
      onDelete: "cascade",
    }),
    expiresAt: at("expires_at").notNull(),
    createdAt: at("created_at").notNull(),
    revoked: at("revoked"),
    confirmation: jsonb("confirmation"),
    scopes: text("scopes").array().notNull(),
  },
  (t) => [
    ofConsent("oauth_access_token_consent_fk", t),
    index("oauth_access_token_consent_idx").on(t.userId, t.clientId),
    index("oauth_access_token_session_id_idx").on(t.sessionId),
    index("oauth_access_token_refresh_id_idx").on(t.refreshId),
    index("oauth_access_token_code_idx").on(t.authorizationCodeId),
  ],
);

/** What an app signed to say who it is, so that nobody can send it twice. */
export const oauthClientAssertion = auth.table("oauth_client_assertion", {
  id: text("id").primaryKey(),
  expiresAt: at("expires_at").notNull(),
});

export const rateLimit = auth.table("rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});
