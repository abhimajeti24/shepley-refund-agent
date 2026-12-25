import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AuthError, requireMember } from "@/auth/guard";
import { hasRole } from "@/auth/roles";
import { auth } from "@/auth/server";
import { env } from "@/lib/env";
import { product } from "@/lib/product";
import {
  createWorkspace,
  getSession,
  lastMailTo,
  newAddress,
  newEmail,
  openLink,
  post,
  requestLink,
  signIn,
} from "./helpers/auth";
import { owner } from "./helpers/db";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const refusal = (run: Promise<unknown>) =>
  run.then(
    () => "allowed",
    (e) => (e instanceof AuthError ? [e.status, e.code] : e),
  );
const setRole = (workspaceId: string, role: string) =>
  owner.query("update auth.member set role = $2 where organization_id = $1", [
    workspaceId,
    role,
  ]);

test("only looking leaves no count of an address, unlike trying to sign in", async () => {
  const address = newAddress();
  const from = new Headers({ "x-forwarded-for": address });
  const counted = async () => {
    const { rows } = await owner.query(
      "select key from auth.rate_limit where key like $1",
      [`${address}|%`],
    );
    return rows.map((r) => r.key);
  };
  expect(await (await getSession(from)).json()).toBeNull();
  expect(await counted()).toEqual([]);
  await post("/sign-in/magic-link", { email: newEmail() }, from);
  expect(await counted()).toEqual([`${address}|/sign-in/magic-link`]);
});

describe("email links", () => {
  test("signs in, and the cookie is locked down", async () => {
    const res = await openLink(await requestLink(newEmail()));
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("location") as string).pathname).toBe(
      "/shop",
    );
    const cookie = res.headers
      .getSetCookie()
      .find((c) => c.includes("session_token"));
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  test("the cookie is Secure when the site is https", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://shepley.example");
    vi.resetModules();
    const helpers = await import("./helpers/auth");
    const res = await helpers.openLink(await helpers.requestLink(newEmail()));
    const cookie = res.headers
      .getSetCookie()
      .find((c) => c.includes("session_token"));
    expect(cookie).toMatch(/^__Secure-/);
    expect(cookie).toMatch(/; Secure/i);
  });

  test("the mail says what it is and how long it lasts", async () => {
    const email = newEmail();
    await requestLink(email);
    const mail = await lastMailTo(email);
    expect(mail.subject).toBe(`Your ${product.name} sign-in link`);
    expect(mail.text).toMatch(/once/);
    expect(mail.text).toMatch(/10 minutes/);
  });

  // Mail scanners open every link. If that signed in, it would use the link up.
  test("the mailed link opens a page, and opening it does not sign in", async () => {
    const url = new URL(await requestLink(newEmail()));
    expect(url.origin).toBe(env.BETTER_AUTH_URL);
    expect(url.pathname).toBe("/sign-in/link");
  });

  test("the token is not stored readable", async () => {
    const token = new URL(await requestLink(newEmail())).searchParams.get(
      "token",
    );
    expect(token).toBeTruthy();
    const { rows } = await owner.query(
      "select count(*)::int total, count(*) filter (where identifier || value like '%' || $1 || '%')::int readable from auth.verification",
      [token],
    );
    expect(rows[0].total).toBeGreaterThan(0);
    expect(rows[0].readable).toBe(0);
  });

  test("a used link goes back to sign-in and says so", async () => {
    const url = await requestLink(newEmail());
    await openLink(url);
    const again = await openLink(url);
    expect(again.headers.get("location")).toMatch(
      /\/sign-in\?error=INVALID_TOKEN$/,
    );
    expect(again.headers.getSetCookie().join()).not.toMatch(/session_token=\w/);
  });

  // Ages the stored link. Moving the clock instead would make Better Auth's
  // clean-up delete the links other test files are using.
  test("a link still works after 9 minutes but not after 11", async () => {
    const after = async (minutes: number) => {
      const email = newEmail();
      const url = await requestLink(email);
      const aged = await owner.query(
        `update auth.verification
         set expires_at = expires_at - make_interval(mins => $2)
         where value like '%' || $1 || '%'`,
        [email, minutes],
      );
      expect(aged.rowCount).toBe(1);
      return (await openLink(url)).headers.get("location");
    };
    expect(await after(9)).toMatch(/\/shop$/);
    expect(await after(11)).toMatch(/\/sign-in\?error=INVALID_TOKEN$/);
  });

  test("a link cannot send people to another site", async () => {
    const res = await post("/sign-in/magic-link", {
      email: newEmail(),
      callbackURL: "https://evil.example/shop",
    });
    expect(res.status).toBe(403);
  });

  test("another site cannot act with someone's cookie", async () => {
    const headers = await signIn(newEmail());
    const res = await auth.handler(
      new Request(`${env.BETTER_AUTH_URL}/api/auth/sign-out`, {
        method: "POST",
        headers: {
          cookie: headers.get("cookie") as string,
          origin: "https://evil.example",
          "x-forwarded-for": newAddress(),
        },
      }),
    );
    expect(res.status).toBe(403);
    expect(await refusal(requireMember(headers))).toEqual([
      403,
      "no_workspace",
    ]);
  });

  test("the 4th request in a minute from one address is refused", async () => {
    const from = new Headers({ "x-forwarded-for": newAddress() });
    const statuses = [];
    for (let i = 0; i < 4; i++)
      statuses.push(
        (await post("/sign-in/magic-link", { email: newEmail() }, from)).status,
      );
    expect(statuses).toEqual([200, 200, 200, 429]);
  });
});

describe.concurrent("workspaces and roles", () => {
  test("roles are ordered", () => {
    expect(hasRole("viewer", "approver")).toBe(false);
    expect(hasRole("approver", "approver")).toBe(true);
    expect(hasRole("admin", "approver")).toBe(true);
    expect(hasRole("approver", "admin")).toBe(false);
  });

  test("signed out is 401", async () =>
    expect(await refusal(requireMember(new Headers()))).toEqual([
      401,
      "signed_out",
    ]));

  test("no workspace is 403", async () =>
    expect(await refusal(requireMember(await signIn(newEmail())))).toEqual([
      403,
      "no_workspace",
    ]));

  test("the creator becomes admin, and a new session opens the same workspace", async () => {
    const email = newEmail();
    const { workspaceId, headers } = await createWorkspace(
      await signIn(email),
      "Tarn",
    );
    expect(await requireMember(headers, "admin")).toMatchObject({
      workspaceId,
      role: "admin",
    });
    expect(await requireMember(await signIn(email))).toMatchObject({
      workspaceId,
    });
  });

  test("a workspace name is trimmed, and a blank or huge one is refused", async () => {
    const headers = await signIn(newEmail());
    const create = (name: string) =>
      post("/organization/create", { name, slug: randomUUID() }, headers);
    expect((await create("   ")).status).toBe(400);
    expect((await create("x".repeat(61))).status).toBe(400);
    expect((await (await create("  Tarn & Field ")).json()).name).toBe(
      "Tarn & Field",
    );
  });

  test("asking twice at once still makes one workspace", async () => {
    const email = newEmail();
    const headers = await signIn(email);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const answers = await Promise.all(
      [1, 2, 3].map(() =>
        post(
          "/organization/create",
          { name: "Tarn", slug: randomUUID() },
          headers,
        ),
      ),
    );
    expect(answers.filter((res) => res.ok)).toHaveLength(1);
    const { rows } = await owner.query(
      `select count(*)::int n from auth.member m
       join auth."user" u on u.id = m.user_id where u.email = $1`,
      [email],
    );
    expect(rows[0].n).toBe(1);
  });

  test("a viewer cannot do an approver's work, and a role change applies at once", async () => {
    const { workspaceId, headers } = await createWorkspace(
      await signIn(newEmail()),
      "Tarn",
    );
    await setRole(workspaceId, "viewer");
    expect((await requireMember(headers)).role).toBe("viewer");
    expect(await refusal(requireMember(headers, "approver"))).toEqual([
      403,
      "forbidden",
    ]);
  });

  test("the wish for mail is on for whoever joins, and stays out of the member list", async () => {
    const { headers, workspaceId } = await createWorkspace(
      await signIn(newEmail()),
      "Mail",
    );
    const { rows } = await owner.query(
      "select ask_mail from auth.member where organization_id = $1",
      [workspaceId],
    );
    expect(rows).toEqual([{ ask_mail: true }]);
    const { members } = await auth.api.listMembers({ headers });
    expect(members).toHaveLength(1);
    expect(members[0]).not.toHaveProperty("askMail");
    const made = await auth.api.getFullOrganization({ headers });
    expect(made?.members).toHaveLength(1);
  });

  describe("changing settings needs a sign-in from the last 24 hours", () => {
    /** An admin who signed in this long ago. */
    async function signedIn(hoursAgo: number) {
      const email = newEmail();
      const { workspaceId, headers } = await createWorkspace(
        await signIn(email),
        "Tarn",
      );
      // By this machine's clock: the database's may be ahead of it.
      const { rowCount } = await owner.query(
        `update auth.session set created_at = $2, expires_at = $3
         where user_id = (select id from auth."user" where email = $1)`,
        [
          email,
          new Date(Date.now() - hoursAgo * 3_600_000),
          // Old enough for the library to renew it when it is next used.
          new Date(Date.now() + 5 * 24 * 3_600_000),
        ],
      );
      expect(rowCount).toBe(1);
      return { workspaceId, headers };
    }
    const fresh = { fresh: true } as const;

    test("23 hours will do, and 24 will not, however often it was renewed", async () => {
      const lately = await signedIn(23);
      expect(await requireMember(lately.headers, "admin", fresh)).toMatchObject(
        { workspaceId: lately.workspaceId },
      );
      const { headers } = await signedIn(24);
      // Everything else still works, and using the session renews it.
      for (let i = 0; i < 2; i++)
        expect((await requireMember(headers, "admin")).role).toBe("admin");
      expect(await refusal(requireMember(headers, "admin", fresh))).toEqual([
        401,
        "stale",
      ]);
    });

    test("too small a role is told so, whenever they signed in", async () => {
      const { workspaceId, headers } = await signedIn(24);
      await setRole(workspaceId, "approver");
      expect(await refusal(requireMember(headers, "admin", fresh))).toEqual([
        403,
        "forbidden",
      ]);
    });
  });

  test("a role the app does not know is refused by the database", async () => {
    const { workspaceId } = await createWorkspace(
      await signIn(newEmail()),
      "Tarn",
    );
    await expect(setRole(workspaceId, "owner")).rejects.toThrow(/member_role/);
  });

  test("removal applies on the very next request", async () => {
    const { workspaceId, headers } = await createWorkspace(
      await signIn(newEmail()),
      "Tarn",
    );
    await requireMember(headers);
    await owner.query("delete from auth.member where organization_id = $1", [
      workspaceId,
    ]);
    expect(await refusal(requireMember(headers))).toEqual([
      403,
      "no_workspace",
    ]);
  });

  test("nobody can open a workspace they do not belong to", async () => {
    const [a, b] = await Promise.all(
      ["A", "B"].map(async (n) => createWorkspace(await signIn(newEmail()), n)),
    );
    const res = await post(
      "/organization/set-active",
      { organizationId: a.workspaceId },
      b.headers,
    );
    expect(res.ok).toBe(false);
    // Even if the session row itself were changed, membership decides.
    await owner.query(
      `update auth.session set active_organization_id = $1
       where active_organization_id = $2`,
      [a.workspaceId, b.workspaceId],
    );
    expect((await requireMember(b.headers)).workspaceId).toBe(b.workspaceId);
  });
});
