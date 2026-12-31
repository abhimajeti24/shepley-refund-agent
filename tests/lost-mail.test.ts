import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { authDb } from "@/db/client";
import { env } from "@/lib/env";
import { MailRefused, sendMail } from "@/lib/mail";
import { asking, finishConnect, removed } from "@/shopify/access";
import { lostMail, tellLost } from "@/shopify/lost";
import { STILL, Still } from "@/shopify/queries";
import { person } from "./helpers/auth";
import { owner } from "./helpers/db";
import { onTeam } from "./helpers/model-server";
import { rowOf } from "./helpers/shopify";

const shopify = await vi.hoisted(async () =>
  (await import("./helpers/shopify")).startShopify(),
);
vi.mock("@/lib/mail", async (real) => ({
  ...(await real<typeof import("@/lib/mail")>()),
  sendMail: vi.fn(),
}));

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.mocked(sendMail).mockReset().mockResolvedValue();
  log = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => shopify.close());

type Shop = Awaited<ReturnType<typeof shopify.connected>>;
const ask = ({ workspaceId }: Shop) => asking(workspaceId)(STILL, {}, Still);
/** From now on Shopify refuses our access. */
const refuse = ({ it }: Shop) =>
  void Object.assign(it, { access: [], refresh: [] });
const leaves = async (shop: Shop) => {
  refuse(shop);
  await removed(shop.address, new Date(Date.now() + 1_000));
};
const mails = ({ address }: Shop) =>
  vi
    .mocked(sendMail)
    .mock.calls.map(([mail]) => mail)
    .filter((mail) => mail.text.includes(address));
const emailOf = async (userId: string) =>
  (await owner.query('select email from auth."user" where id = $1', [userId]))
    .rows[0].email as string;
/** Waits until nothing is left to be told, or until it was given back. */
const told = ({ workspaceId }: Shop) =>
  vi.waitFor(async () =>
    expect(await rowOf(workspaceId)).toMatchObject({
      lost_told_at: expect.any(Date),
      lost_told_to: null,
    }),
  );
const givenBack = ({ workspaceId }: Shop, to: string[]) =>
  vi.waitFor(async () =>
    expect(await rowOf(workspaceId)).toMatchObject({
      lost_told_at: null,
      lost_told_to: to,
    }),
  );

const ADDRESS = "example-store.myshopify.com";
const ELSE =
  "Every admin of the store gets this mail, whatever they chose for mails about cases.";
test.each<[string, Parameters<typeof lostMail>[0], string[]]>([
  [
    "the access has ended",
    { address: ADDRESS, removed: false, team: false, live: true },
    [
      `Shopify has ended Shepley's access to ${ADDRESS}.`,
      `New tickets are refused until the store is connected again. An admin does that here:\n${env.BETTER_AUTH_URL}/shop`,
      ELSE,
    ],
  ],
  [
    "the app was removed and Team is paid for",
    { address: ADDRESS, removed: true, team: true, live: true },
    [
      `Shepley was removed from ${ADDRESS} in Shopify. It has no access to the store any more.`,
      `New tickets are refused until the store is connected again. An admin does that here:\n${env.BETTER_AUTH_URL}/shop`,
      `Team goes on and is charged each month until you end it on the Plan page:\n${env.BETTER_AUTH_URL}/plan`,
      ELSE,
    ],
  ],
  [
    "Team is a test, and nobody is charged",
    { address: ADDRESS, removed: true, team: true, live: false },
    [
      `Shepley was removed from ${ADDRESS} in Shopify. It has no access to the store any more.`,
      `New tickets are refused until the store is connected again. An admin does that here:\n${env.BETTER_AUTH_URL}/shop`,
      `Team goes on until you end it on the Plan page:\n${env.BETTER_AUTH_URL}/plan`,
      ELSE,
    ],
  ],
])("the mail, word for word: %s", (_, about, text) => {
  expect(lostMail(about)).toEqual({
    subject: "Shepley lost its access to your store",
    text: text.join("\n\n"),
  });
});

describe("one loss", () => {
  test("ten tickets fail at the same moment: one mail to each admin, and to nobody else", async () => {
    const shop = await shopify.connected();
    const second = await person(shop.workspaceId, "admin", { off: true });
    await person(shop.workspaceId, "approver");
    await person(shop.workspaceId, "viewer");
    await owner.query(
      `insert into auth.former (organization_id, user_id, name, email)
       values ($1, 'gone', 'Ines', 'ines@example.com')`,
      [shop.workspaceId],
    );
    const other = await shopify.connected();
    refuse(shop);
    await owner.query(
      "update stores set access_until = now() where workspace_id = $1",
      [shop.workspaceId],
    );
    const all = await Promise.allSettled(
      Array.from({ length: 10 }, () => ask(shop)),
    );
    expect(all.map((one) => one.status)).toEqual(Array(10).fill("rejected"));
    await told(shop);
    const to = [await emailOf(shop.admin.userId), second.email].sort();
    expect(
      mails(shop)
        .map((mail) => mail.to)
        .sort(),
    ).toEqual(to);
    const { lost_at } = await rowOf(shop.workspaceId);
    expect(mails(shop).map((mail) => mail.key)).toContain(
      `lost/${shop.workspaceId}/${+lost_at}/${shop.admin.userId}`,
    );
    expect(mails(shop)[0]).toMatchObject({
      about: "store",
      ...lostMail({
        address: shop.address,
        removed: false,
        team: false,
        live: false,
      }),
    });
    // Nor does the daily run, or a message from Shopify that comes later.
    await tellLost(shop.workspaceId);
    await removed(shop.address, new Date(Date.now() + 1_000));
    await tellLost(shop.workspaceId);
    expect(mails(shop)).toHaveLength(2);
    expect(mails(other)).toEqual([]);
    expect(await rowOf(other.workspaceId)).toMatchObject({
      lost_told_at: null,
      lost_told_to: null,
    });
    expect(log).not.toHaveBeenCalled();
  });

  test("the app was removed: one mail that says so, also when Shopify sends its message three times", async () => {
    const shop = await shopify.connected();
    await onTeam(shop.workspaceId);
    await leaves(shop);
    await Promise.all([leaves(shop), leaves(shop)]);
    await told(shop);
    expect(mails(shop)).toHaveLength(1);
    expect(mails(shop)[0]).toMatchObject(
      lostMail({
        address: shop.address,
        removed: true,
        team: true,
        live: false,
      }),
    );
  });

  test("where Team is ended already it says nothing of it", async () => {
    const shop = await shopify.connected();
    await onTeam(shop.workspaceId);
    await owner.query(
      `update auth.subscription set cancel_asked_at = now(), cancel_known_at = now()
       where organization_id = $1`,
      [shop.workspaceId],
    );
    await leaves(shop);
    await told(shop);
    expect(mails(shop)).toHaveLength(1);
    expect(mails(shop)[0].text).not.toContain("Team");
  });

  test("connected again and lost again: that is another one", async () => {
    const shop = await shopify.connected();
    await leaves(shop);
    await told(shop);
    const back = await shopify.approve(shop.admin);
    expect(await finishConnect(back, shop.admin)).toBeNull();
    expect(await rowOf(shop.workspaceId)).toMatchObject({
      lost_told_at: null,
      lost_told_to: null,
    });
    // Connected, there is nothing to tell.
    await tellLost(shop.workspaceId);
    expect(mails(shop)).toHaveLength(1);
    await leaves(shop);
    await told(shop);
    const keys = mails(shop).map((mail) => mail.key);
    expect(new Set(keys).size).toBe(2);
  });
});

describe("a mail that fails", () => {
  test.each([
    ["Resend is away", new Error("mail was not accepted: rate_limit_exceeded")],
    ["the day has no place left", new MailRefused("no place left today")],
  ])("%s: it is given back, and the next try goes only to who missed it", async (_, why) => {
    const shop = await shopify.connected();
    const second = await person(shop.workspaceId, "admin");
    vi.mocked(sendMail).mockImplementation(async ({ to }) => {
      if (to === second.email) throw why;
    });
    await leaves(shop);
    await givenBack(shop, [shop.admin.userId]);
    expect(log.mock.calls).toEqual([[`store mail: ${why.message}`]]);
    expect(mails(shop)).toHaveLength(2);

    await expect(tellLost(shop.workspaceId)).rejects.toThrow(why.message);
    vi.mocked(sendMail).mockReset().mockResolvedValue();
    await tellLost(shop.workspaceId);
    await told(shop);
    expect(mails(shop).map((mail) => mail.to)).toEqual([second.email]);
  });

  test("a server that stopped in the middle keeps it for ten minutes, and then it is anybody's", async () => {
    const shop = await shopify.connected();
    const second = await person(shop.workspaceId, "admin");
    const left = (minutes: number) =>
      owner.query(
        `update stores set lost_at = now(), access_token = null, refresh_token = null,
           lost_told_at = now() - $2 * interval '1 minute', lost_told_to = array[$3]
         where workspace_id = $1`,
        [shop.workspaceId, minutes, second.userId],
      );
    await left(9);
    await tellLost(shop.workspaceId);
    expect(mails(shop)).toEqual([]);
    await left(11);
    await Promise.all([tellLost(shop.workspaceId), tellLost(shop.workspaceId)]);
    await told(shop);
    expect(mails(shop).map((mail) => mail.to)).toEqual([
      await emailOf(shop.admin.userId),
    ]);
  });

  test("an admin who is removed before the next try gets none, and one who is new gets one", async () => {
    const shop = await shopify.connected();
    const second = await person(shop.workspaceId, "admin");
    vi.mocked(sendMail).mockImplementation(async ({ to }) => {
      if (to === second.email) throw new Error("mail was not accepted");
    });
    await leaves(shop);
    await givenBack(shop, [shop.admin.userId]);
    await owner.query("delete from auth.member where user_id = $1", [
      second.userId,
    ]);
    const third = await person(shop.workspaceId, "admin");
    vi.mocked(sendMail).mockReset().mockResolvedValue();
    await tellLost(shop.workspaceId);
    await told(shop);
    expect(mails(shop).map((mail) => mail.to)).toEqual([third.email]);
  });

  test("connected again after the first mail: the others get none, and nothing is left to tell", async () => {
    const shop = await shopify.connected();
    await person(shop.workspaceId, "admin");
    await person(shop.workspaceId, "admin");
    vi.mocked(sendMail).mockImplementation(async () => {
      const back = await shopify.approve(shop.admin);
      expect(await finishConnect(back, shop.admin)).toBeNull();
    });
    await owner.query(
      `update stores set lost_at = now(), access_token = null, refresh_token = null
       where workspace_id = $1`,
      [shop.workspaceId],
    );
    await tellLost(shop.workspaceId);
    expect(mails(shop)).toHaveLength(1);
    expect(await rowOf(shop.workspaceId)).toMatchObject({
      lost_at: null,
      lost_told_at: null,
      lost_told_to: null,
    });
  });

  test("it is tried for seven days after the loss, and then no more", async () => {
    const shop = await shopify.connected();
    for (const [column, other] of [
      ["lost_at", "removed_at"],
      ["removed_at", "lost_at"],
    ]) {
      const lost = (hours: number) =>
        owner.query(
          `update stores set ${column} = now() - $2 * interval '1 hour',
             ${other} = null, lost_told_at = null where workspace_id = $1`,
          [shop.workspaceId, hours],
        );
      vi.mocked(sendMail).mockClear();
      await lost(7 * 24 + 1);
      await tellLost(shop.workspaceId);
      expect(mails(shop)).toEqual([]);
      await lost(7 * 24 - 1);
      await tellLost(shop.workspaceId);
      expect(mails(shop)).toHaveLength(1);
    }
  });

  test("the database fails after it was taken: the next try has it at once", async () => {
    const shop = await shopify.connected();
    await owner.query(
      "update stores set removed_at = now() where workspace_id = $1",
      [shop.workspaceId],
    );
    const select = vi.spyOn(authDb, "select").mockImplementationOnce(() => {
      throw new Error("the connection was lost");
    });
    onTestFinished(() => select.mockRestore());
    await expect(tellLost(shop.workspaceId)).rejects.toThrow(
      "the connection was lost",
    );
    await tellLost(shop.workspaceId);
    expect(mails(shop)).toHaveLength(1);
  });
});
