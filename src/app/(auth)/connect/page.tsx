import { isAPIError } from "better-auth/api";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  currentMember,
  currentUser,
  currentWorkspace,
  signedInLately,
} from "@/auth/page";
import { auth } from "@/auth/server";
import { SignOut } from "@/components/sign-out";
import { appAddress, appName, wayBack } from "@/connect/app-name";
import { NO_ROOM } from "@/connect/new-apps";
import { canDo, READ } from "@/connect/scopes";
import { withWorkspace } from "@/db/client";
import { dropData } from "@/lib/log";
import { product } from "@/lib/product";
import { signInAgain } from "@/lib/return-path";
import { REVIEW } from "@/review/plugin";
import { storeOf } from "@/shop/store";
import { Decide } from "./decide";

export const metadata: Metadata = { title: "Connect an app" };

/**
 * The library sends whoever wants to connect an AI app here, with the app's
 * request signed in the address. It is carried as it is, also through a sign-in.
 */
export default async function Connect({ searchParams }: PageProps<"/connect">) {
  const asked = new URLSearchParams(
    Object.entries(await searchParams).flatMap(([name, value]) =>
      [value ?? []].flat().map((one): [string, string] => [name, one]),
    ),
  );
  const client = asked.get("client_id") ?? "";
  // It checks that the request is signed, and less than five minutes old.
  const app = await auth.api
    .getOAuthClientPublicPrelogin({
      body: { client_id: client, oauth_query: asked.toString() },
    })
    .catch((e) => {
      if (!isAPIError(e)) dropData(e);
      if (e.body?.code === NO_ROOM) return NO_ROOM;
      return e.statusCode === 429 ? "busy" : null;
    });
  if (!app || typeof app === "string") {
    const why = app ?? asked.get("error");
    return (
      <Instead title="This app is not connected">
        {why === NO_ROOM
          ? "Too many new apps asked to be connected today. Start again from your app tomorrow. Apps that are connected already go on working."
          : why === "busy"
            ? "There were too many tries. Wait a minute, then start again from your app."
            : "Its request was not complete, or it is more than five minutes old. Go back to your app and connect it again from there."}
      </Instead>
    );
  }

  const path = `/connect?${asked}`;
  const user = await currentUser();
  const signIn = `/sign-in?next=${encodeURIComponent(path)}` as const;
  if (!user) redirect(signIn);
  if (user.guest)
    return (
      <Instead
        title="Apps connect to an account"
        link={{ href: signIn, text: "Sign in" }}
      >
        A guest shop has none. Sign in to connect this app to your workspace.
      </Instead>
    );
  if (user.id === REVIEW)
    return (
      <Instead
        title="Apps connect to an account"
        link={{ href: "/asks", text: `Back to ${product.name}` }}
      >
        The login for reviewers can’t connect one.
      </Instead>
    );
  const [member, workspace] = await Promise.all([
    currentMember(),
    currentWorkspace(),
  ]);
  if (!member || !workspace)
    return (
      <Instead
        title="Apps connect to a workspace"
        link={{ href: "/welcome", text: "Open a workspace" }}
      >
        You have none yet. Open one, then go back to your app and connect it
        again.
      </Instead>
    );
  if (!(await signedInLately())) redirect(signInAgain(path) as "/sign-in");

  const { host, address } = appAddress(client);
  const name = appName(app.client_name) ?? host;
  const back = wayBack(asked.get("redirect_uri") ?? "");
  const scopes = asked.get("scope")?.split(" ") ?? [];
  const store = await withWorkspace(member.workspaceId, storeOf);
  return (
    <>
      <h1 className="text-2xl font-semibold break-words">
        Connect {name} to {product.name}
      </h1>
      <p className="mt-3 break-words">
        <strong className="font-semibold">{name}</strong>, from{" "}
        <strong className="font-semibold">{host}</strong>, wants access to your
        workspace <strong className="font-semibold">{workspace.name}</strong>.
        Any app can choose this name, so check its whole address:
      </p>
      <p className="mt-1 text-sm wrap-anywhere">{address}</p>
      <h2 className="mt-6 font-semibold">What it can do</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        {canDo(scopes).map((does) => (
          <li key={does}>{does}</li>
        ))}
      </ul>
      <p className="mt-2">It can’t approve, change or save anything.</p>
      <h2 className="mt-6 font-semibold">Where it goes</h2>
      <p className="mt-2 break-words">
        What it reads goes to the company behind the app.
        {store
          ? " The names and addresses of your customers, and what they wrote, are left out."
          : scopes.includes(READ) &&
            " That includes the name or address of each customer and what they wrote, also in a ticket that somebody sent there."}
      </p>
      <p className="mt-2 break-words">
        {back.here ? (
          <>
            After this you go to a program at{" "}
            <strong className="font-semibold">{back.to}</strong>. It runs on
            this computer. Go on only if you started it there.
          </>
        ) : (
          <>
            After this you go to{" "}
            <strong className="font-semibold">{back.to}</strong>.
          </>
        )}
      </p>
      <Decide
        query={asked.toString()}
        shown={{ userId: member.userId, workspaceId: member.workspaceId }}
      />
      <div className="mt-8 border-t border-line pt-6">
        <p className="text-sm break-words text-slate">
          Signed in as {user.email}
        </p>
        <SignOut kind="quiet" label="Use another account" to={signIn} />
      </div>
    </>
  );
}

/** Said in place of the question, where there is nothing to agree to. */
function Instead({
  title,
  link,
  children,
}: {
  title: string;
  link?: { href: string; text: string };
  children: React.ReactNode;
}) {
  return (
    <>
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="mt-3">{children}</p>
      {link && (
        <Link
          href={link.href as "/sign-in"}
          prefetch={false}
          className="mt-3 inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline"
        >
          {link.text}
        </Link>
      )}
    </>
  );
}
