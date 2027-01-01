import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { broken } from "./helpers/addresses";
import { createWorkspace, newEmail, person, signIn } from "./helpers/auth";
import { bareWorkspace, owner } from "./helpers/db";

// Some tests here start the script six times or more, each a program of its own.
vi.setConfig({ testTimeout: 60_000 });

// What goes on after an answer. On Vercel this keeps the function alive.
const later = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock("@vercel/functions", async (real) => ({
  ...(await real<typeof import("@vercel/functions")>()),
  waitUntil: (work: Promise<unknown>) => {
    later.push(work);
  },
}));
// Works as it is, until a test makes one call of it fail.
vi.mock("@/lib/counted", async (real) => {
  const it = await real<typeof import("@/lib/counted")>();
  return { ...it, takePlaces: vi.fn(it.takePlaces) };
});

// The app a second time, as it is where Resend sends its mail. The helpers
// above are from the first, which writes mail to a file and signs anyone in.
let live: {
  post: typeof import("./helpers/auth").post;
  link: typeof import("@/auth/link-mail");
  authDb: typeof import("@/db/client").authDb;
  takePlaces: typeof import("@/lib/counted").takePlaces;
};
beforeAll(async () => {
  vi.stubEnv("MAIL_TRANSPORT", "resend");
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("MAIL_FROM", "hello@example.com");
  vi.resetModules();
  live = {
    post: (await import("./helpers/auth")).post,
    link: await import("@/auth/link-mail"),
    authDb: (await import("@/db/client")).authDb,
    takePlaces: (await import("@/lib/counted")).takePlaces,
  };
  vi.unstubAllEnvs();
});

/** Stands in for Resend. */
const resend = vi.fn(async (_url: string, _init: RequestInit) =>
  Response.json({ id: "1" }),
);
beforeEach(() => {
  vi.stubGlobal("fetch", resend);
});
afterEach(() => {
  later.length = 0;
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Asks for a link as the sign-in page does, and gives all of the answer. */
async function ask(email: string) {
  const res = await live.post("/sign-in/magic-link", {
    email,
    callbackURL: "/asks",
    errorCallbackURL: "/sign-in",
  });
  return {
    status: res.status,
    body: await res.text(),
    headers: [...res.headers],
  };
}
const settled = () => Promise.all(later.splice(0));
const sentTo = () =>
  resend.mock.calls.map(([, init]) => JSON.parse(init.body as string).to);
const invite = (email: string) =>
  owner.query("insert into auth.invite (email) values ($1)", [email]);
const YES = { status: 200, body: '{"status":true}' };

test("a stranger and an invited person get the same answer, and one of them a mail", async () => {
  const [stranger, invited] = [newEmail(), newEmail()];
  await invite(invited);
  const answers = [await ask(stranger), await ask(invited)];
  expect(answers[0]).toMatchObject(YES);
  expect(answers[1]).toEqual(answers[0]);
  await settled();
  expect(sentTo()).toEqual([invited]);
  // The stranger took no place among the mails of the day.
  expect(live.takePlaces).toHaveBeenCalledTimes(1);
});

test("the mail leads to the page whose button signs them in", async () => {
  const email = newEmail();
  await invite(email);
  await ask(email);
  await settled();
  const mail = JSON.parse(resend.mock.calls[0][1].body as string);
  expect(mail.subject).toBe("Your Shepley sign-in link");
  expect(mail.text).toMatch(/\/sign-in\/link\?token=\w+&callbackURL=%2Fasks/);
});

test("the answer waits neither for the lookup nor for the mail service", async () => {
  const email = newEmail();
  await invite(email);
  resend.mockReturnValue(new Promise(() => {}));
  // Until it is let go, nobody can look anyone up.
  const other = await owner.connect();
  const letGo = () => other.query("rollback");
  onTestFinished(() => letGo().then(() => other.release()));
  await other.query("begin");
  await other.query("lock table auth.invite in access exclusive mode");
  expect(await ask(email)).toMatchObject(YES);
  expect(later).toHaveLength(1);
  expect(resend).not.toHaveBeenCalled();
  await letGo();
  await vi.waitFor(() => expect(sentTo()).toEqual([email]), 10_000);
});

test("a mail that is refused changes no answer and logs no address", async () => {
  const email = newEmail();
  await invite(email);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  resend.mockResolvedValueOnce(
    Response.json(
      { name: "validation_error", message: `${email} was refused` },
      { status: 403 },
    ),
  );
  expect(await ask(email)).toMatchObject(YES);
  await settled();
  expect(log.mock.calls).toEqual([
    ["sign-in link: mail was not accepted: validation_error"],
  ]);
  expect(await ask(email)).toMatchObject(YES);
  await settled();
  expect(sentTo()).toEqual([email, email]);
  expect(log).toHaveBeenCalledTimes(1);
});

test.each<[string, (lost: Error) => unknown, string]>([
  [
    "the lookup",
    (lost) =>
      vi.spyOn(live.authDb, "select").mockImplementationOnce(() => {
        throw lost;
      }),
    "connection lost",
  ],
  [
    "counting",
    (lost) => vi.mocked(live.takePlaces).mockRejectedValueOnce(lost),
    "connection lost",
  ],
  [
    "sending",
    (lost) => resend.mockRejectedValueOnce(lost),
    "mail was not accepted: application_error",
  ],
  [
    "waiting for an answer that never comes",
    () => {
      vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
      resend.mockImplementationOnce(async (_url, { signal }) => {
        signal?.throwIfAborted();
        return new Promise(() => {});
      });
    },
    "mail was not accepted: application_error",
  ],
])("%s fails: one line in the log, without the address", async (_what, fail, why) => {
  const email = newEmail();
  await invite(email);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  // As Drizzle says it, with what the query was given.
  fail(
    new Error(`Failed query: select 1\nparams: ${email}`, {
      cause: new Error("connection lost"),
    }),
  );
  await live.link.mailLink(email, "http://localhost:3000/verify?token=t");
  await settled();
  expect(log.mock.calls).toEqual([[`sign-in link: ${why}`]]);
});

test("capitals do not matter", async () => {
  const email = newEmail("kim");
  await invite(email);
  await ask(email.replace("kim", "Kim").replace("example", "EXAMPLE"));
  await settled();
  // To the address that was invited, not to the one that was typed.
  expect(sentTo()).toEqual([email]);
  await expect(invite(newEmail("Kim"))).rejects.toThrow(/invite_lower/);
});

test("someone with an account gets a link without an invitation", async () => {
  const { email } = await person(await bareWorkspace(), "viewer");
  await ask(email);
  await settled();
  expect(sentTo()).toEqual([email]);
});

test("a guest's made-up address gets none", async () => {
  // One that could exist, so that it is the guest who is refused.
  const { email } = await person(await bareWorkspace(), "admin", {
    guest: true,
  });
  await ask(email);
  await settled();
  expect(sentTo()).toEqual([]);
});

test("an invitation of the sign-in library gives nobody a link", async () => {
  const ws = await bareWorkspace();
  const { userId } = await person(ws, "admin");
  const email = newEmail();
  await owner.query(
    `insert into auth.invitation
       (id, organization_id, email, role, status, expires_at, inviter_id)
     values ($1, $2, $3, 'viewer', 'pending', now() + interval '1 day', $4)`,
    [randomUUID(), ws, email, userId],
  );
  expect(await ask(email)).toMatchObject(YES);
  await settled();
  expect(sentTo()).toEqual([]);
});

// The first two look the address up, so an admin could tell by time who has an
// account. The third is in tests/store-invite.test.ts, with what it was good for.
// The last two know nothing of the last admin, and of what a workspace leaves.
test.each([
  "/organization/invite-member",
  "/organization/remove-member",
  "/organization/leave",
  "/organization/update-member-role",
  "/organization/delete",
])("%s is off for an admin too, however it is written", async (path) => {
  const { workspaceId, headers } = await createWorkspace(
    await signIn(newEmail()),
    "Tarn",
  );
  const { email, userId } = await person(workspaceId, "viewer");
  const stranger = newEmail();
  const { rows: found } = await owner.query(
    "select id from auth.member where user_id = $1",
    [userId],
  );
  const rows = async () =>
    (
      await owner.query(
        `select email, role from auth.invitation where organization_id = $1
         union all
         select u.email, m.role from auth.member m join auth."user" u on u.id = m.user_id
         where m.organization_id = $1 order by email`,
        [workspaceId],
      )
    ).rows;
  const before = await rows();
  for (const written of [
    path,
    `${path}/`,
    `${path}?x=1`,
    `/${path}`,
    path.replace("/organization", "/organization/"),
    path.replace("organization", "Organization"),
    path.replace("n/", "n%2F"),
    path.replace("e", "%65"),
    `/sign-in/..${path}`,
    `/sign-in/%2e%2e${path}`,
  ])
    for (const address of [email, stranger]) {
      const res = await live.post(
        written,
        {
          email: address,
          role: "approver",
          memberId: found[0].id,
          memberIdOrEmail: address,
          organizationId: workspaceId,
        },
        headers,
      );
      expect([written, res.status]).toEqual([written, 404]);
    }
  expect(await rows()).toEqual(before);
});

/** Runs `pnpm invite` with these words, without pnpm. */
const script = (...words: string[]) => scriptOn(undefined, ...words);
/** The same with another address of the database. */
const scriptOn = (address: string | undefined, ...words: string[]) =>
  new Promise<{ code: unknown; said: string }>((done) => {
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
    const [, ...given] = scripts.invite.split(" ");
    const env = { ...process.env };
    if (address) env.AUTH_DATABASE_URL = address;
    execFile(process.execPath, [...given, ...words], { env }, (e, out, err) =>
      done({ code: e ? e.code : 0, said: out + err }),
    );
  });

test.each(
  broken,
)("the script says nothing of an address it cannot use: %s", async (address) => {
  const { code, said } = await scriptOn(address);
  expect(said).not.toContain("MADEUP");
  expect(said).toBe(
    "invite: AUTH_DATABASE_URL is not a whole address. See .env.example. Nothing was changed.\n",
  );
  expect(code).toBe(1);
});

test("the script says why it got no connection, without the password", async () => {
  const { code, said } = await scriptOn("postgresql://u:MADEUP@h.invalid/db");
  expect(said).toMatch(/^invite: getaddrinfo \w+ h\.invalid\n$/);
  expect(code).toBe(1);
});

test("the script adds, lists and removes", async () => {
  const { hostname, pathname, password } = new URL(
    process.env.AUTH_DATABASE_URL as string,
  );
  const database = `Database: ${pathname.slice(1)} on ${hostname}\n`;
  const email = newEmail("kim");

  const added = await script(email.replace("kim", "Kim"));
  expect(added.code).toBe(0);
  expect(added.said).toBe(
    `${database}Invited: ${email}\nNo mail was sent. They can ask for a link on the sign-in page.\n`,
  );
  expect(await live.link.mayGetLink(email)).toBe(true);
  expect((await script(email)).said).toBe(
    `${database}Invited before: ${email}\n`,
  );

  const all = await script();
  expect(all.code).toBe(0);
  expect(all.said.startsWith(database)).toBe(true);
  expect(all.said.split("\n")).toContain(email);

  const removed = await script("--remove", email);
  expect(removed).toEqual({
    code: 0,
    said: `${database}No longer invited: ${email}\n`,
  });
  expect(await live.link.mayGetLink(email)).toBe(false);
  expect((await script("--remove", email)).said).toBe(
    `${database}No invitation for ${email}\n`,
  );

  for (const { said } of [added, all, removed])
    expect(said).not.toContain(password);
});

test("the script refuses what is no address", async () => {
  const email = newEmail("kim");
  await Promise.all(
    [
      ["kim"],
      // Not the same as nothing, which would list everyone.
      [""],
      ["--remove"],
      [email, "kim"],
      ["--all"],
    ].map(async (words) => {
      const { code, said } = await script(...words);
      expect(code, words.join(" ")).toBe(1);
      expect(said).toMatch(/^invite: .+\n$/);
    }),
  );
  expect(await live.link.mayGetLink(email)).toBe(false);
});

test("the script says that an account stays", async () => {
  const { email } = await person(await bareWorkspace(), "viewer");
  await invite(email);
  const { code, said } = await script("--remove", email);
  expect(code).toBe(0);
  expect(said).toContain(
    "They have an account, and it stays. They can still get a link.",
  );
  expect(await live.link.mayGetLink(email)).toBe(true);
});

describe("the script invites for a store", () => {
  const NOT_SENT =
    "No mail was sent. They can ask for a link on the sign-in page.";
  const NO_ADMIN =
    "This store has no admin yet, and only an admin can connect it. Invite one too.";
  const NOTHING =
    "They have a workspace already. This invitation does nothing as long as they are in it. Deleting their account deletes the invitation too.";
  /** One that no other test uses. */
  const newStore = () => `example-store-${randomUUID()}.myshopify.com`;
  /** What it said, line by line, without the one that names the database. */
  const lines = async (...words: string[]) => {
    const { code, said } = await script(...words);
    const [database, ...rest] = said.trimEnd().split("\n");
    expect(database).toMatch(/^Database: /);
    expect(code).toBe(0);
    return rest;
  };
  const kept = async (email: string) =>
    (
      await owner.query(
        "select store, role from auth.invite where email = $1",
        [email],
      )
    ).rows;

  test("with a role, and lists both", async () => {
    const [store, email] = [newStore(), newEmail("mara")];
    expect(
      await lines(
        email,
        "--store",
        store.replace("example", "Example"),
        "--role",
        "admin",
      ),
    ).toEqual([`Invited: ${email}, admin of ${store}`, NOT_SENT]);
    expect(await kept(email)).toEqual([{ store, role: "admin" }]);
    expect(await live.link.mayGetLink(email)).toBe(true);
    expect(await lines()).toContain(`${email}, admin of ${store}`);
    expect(await lines("--remove", email)).toEqual([
      `No longer invited: ${email}`,
    ]);
  });

  test("says when the store has no admin, neither invited nor there", async () => {
    const [store, other] = [newStore(), newStore()];
    const add = (role: string, to = store) =>
      lines(newEmail("mara"), "--store", to, "--role", role);
    expect((await add("viewer")).slice(1)).toEqual([NOT_SENT, NO_ADMIN]);
    expect((await add("approver")).slice(1)).toEqual([NOT_SENT, NO_ADMIN]);
    expect((await add("admin")).slice(1)).toEqual([NOT_SENT]);
    expect((await add("viewer")).slice(1)).toEqual([NOT_SENT]);

    // One that is in its workspace, whose invitation is gone.
    const ws = await bareWorkspace();
    await owner.query(
      "insert into stores (workspace_id, address) values ($1, $2)",
      [ws, other],
    );
    await person(ws, "approver");
    expect(await add("viewer", other)).toContain(NO_ADMIN);
    await person(ws, "admin");
    expect(await add("viewer", other)).not.toContain(NO_ADMIN);
  });

  test("says when the person has a workspace already", async () => {
    const { email } = await person(await bareWorkspace(), "viewer");
    expect(
      await lines(email, "--store", newStore(), "--role", "admin"),
    ).toContain(NOTHING);
  });

  test("taking an invitation back says who keeps their place in a store", async () => {
    const [store, ws] = [newStore(), await bareWorkspace()];
    await owner.query(
      "insert into stores (workspace_id, address) values ($1, $2)",
      [ws, store],
    );
    const { email } = await person(ws, "approver");
    const stays = [
      "They have an account, and it stays. They can still get a link.",
      `They are approver in the workspace of ${store}. Removing the invitation does not take that away.`,
    ];
    await invite(email);
    expect(await lines("--remove", email)).toEqual([
      `No longer invited: ${email}`,
      ...stays,
    ]);
    // As after they opened the workspace, which uses the invitation up.
    expect(await lines("--remove", email)).toEqual([
      `No invitation for ${email}`,
      ...stays,
    ]);
    // Another workspace is no store's.
    const other = await person(await bareWorkspace(), "approver");
    expect(await lines("--remove", other.email)).toEqual([
      `No invitation for ${other.email}`,
      stays[0],
    ]);
  });

  test("an invitation that is there stays, and it says what it holds", async () => {
    const [store, email] = [newStore(), newEmail("mara")];
    const held = `Invited before: ${email}, admin of ${store}`;
    const STAYS =
      "That invitation stays as it was. To change it, remove it first.";
    await lines(email, "--store", store, "--role", "admin");
    expect(await lines(email, "--store", store, "--role", "admin")).toEqual([
      held,
    ]);
    for (const words of [
      ["--store", store, "--role", "viewer"],
      ["--store", newStore(), "--role", "admin"],
      [],
    ])
      expect(await lines(email, ...words)).toEqual([held, STAYS]);
    expect(await kept(email)).toEqual([{ store, role: "admin" }]);

    const plain = newEmail("mara");
    await lines(plain);
    expect(await lines(plain, "--store", store, "--role", "admin")).toEqual([
      `Invited before: ${plain}`,
      STAYS,
    ]);
    expect(await kept(plain)).toEqual([{ store: null, role: null }]);
  });

  test("refuses half of it, another role and what is no store", async () => {
    const [store, email] = [newStore(), newEmail("mara")];
    for (const words of [
      [email, "--store", store],
      [email, "--role", "admin"],
      [email, "--store", store, "--role", "owner"],
      [email, "--store", store, "--role", ""],
      [email, "--store", "", "--role", "admin"],
      [email, "--store", "example.com", "--role", "admin"],
      [email, "--store", `https://${store}`, "--role", "admin"],
      [email, "--store", `${store}/admin`, "--role", "admin"],
      [email, "--store", `-${store}`, "--role", "admin"],
      ["--store", store, "--role", "admin"],
      ["--remove", email, "--store", store, "--role", "admin"],
    ]) {
      const { code, said } = await script(...words);
      expect(code, words.join(" ")).toBe(1);
      expect(said).toMatch(/^invite: .+\n$/);
    }
    expect(await kept(email)).toEqual([]);
    // It starts the script eleven times.
  }, 60_000);
});
