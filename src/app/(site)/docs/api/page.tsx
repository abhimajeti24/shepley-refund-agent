import type { Metadata } from "next";
import Link from "next/link";
import {
  type ApiErrorCode,
  apiErrors,
  caseStates,
  keyLimits,
  ticketLimits,
} from "@/api/facts";
import { KEPT } from "@/daily/kept";
import { guestLimits } from "@/guest/limits";
import { env, modelOn } from "@/lib/env";
import { actionNames } from "@/lib/format";
import { product } from "@/lib/product";
import {
  answerAt,
  caseExamples,
  curlCase,
  curlTicket,
  errorAdvice,
  signInHours,
  states,
  whoGetsAi,
} from "@/site/docs";
import { Code, DocsPage, link, metadataOf, Name, Names } from "../parts";

export const metadata: Metadata = metadataOf("/docs/api");

const { origin } = new URL(env.BETTER_AUTH_URL);
const types = new Intl.ListFormat("en-GB", { type: "disjunction" }).format(
  Object.keys(actionNames)
    .filter((action) => action !== "reply_only")
    .map((action) => `\`${action}\``),
);
const many = (n: number) => n.toLocaleString("en-US");

export default function Api() {
  return (
    <DocsPage
      href="/docs/api"
      lead={
        <>
          <p>
            Your own system sends a ticket with a key. Each ticket opens a case.
            Your system reads the case until it is done, and passes the reply on
            to your customer. Call it from your server, never from a web page: a
            key in a page is a key for everyone.
          </p>
          <p className="rounded-sm border border-slate bg-paper px-4 py-3">
            {modelOn()
              ? `${whoGetsAi} Any other goes straight to a person, and says so.`
              : "On this site no model is connected. A ticket you send goes straight to a person, and says so."}
          </p>
        </>
      }
      parts={[
        {
          id: "key",
          title: "Make a key",
          body: (
            <>
              <p>
                An admin makes a key in the app, under Settings and then API
                keys. That takes a sign-in from the last {signInHours} hours. In
                a guest shop you are the admin.
              </p>
              <p>
                The key is shown once. Keep it where your system keeps its
                passwords.
              </p>
              <p>
                A key belongs to the shop, not to the person who made it. It
                works until someone revokes it, also when that person has left.
                When a shop is deleted, so are its keys. It opens the two
                addresses on this page and nothing else.
              </p>
            </>
          ),
        },
        {
          id: "send",
          title: "Send a ticket",
          body: (
            <>
              <p>
                Send a POST request with a JSON body and the three headers
                below. Give each ticket an <Name>Idempotency-Key</Name> of its
                own.{" "}
                <a href="#again" className={link}>
                  Why it matters
                </a>
              </p>
              <p>
                The examples are for a Unix shell, with your key in{" "}
                <Name>SHEPLEY_KEY</Name>. The customer and the order in this one
                are in every sample shop, so it works as it stands.
              </p>
              <Code label="Sending a ticket">{curlTicket(origin)}</Code>
              <Names
                head={["Field", "What it holds"]}
                rows={[
                  {
                    name: "from",
                    means: `The customer’s email address, up to ${many(ticketLimits.from)} characters. It decides whose orders the case is about.`,
                  },
                  {
                    name: "subject",
                    means: `1 to ${many(ticketLimits.subject)} characters.`,
                  },
                  {
                    name: "message",
                    means: `1 to ${many(ticketLimits.message)} characters.`,
                  },
                ]}
              />
              <p>
                All three are needed, and no other field is taken. The whole
                body can be up to {ticketLimits.bodyBytes / 1024} KB.
              </p>
              <p>
                The answer has status 201 and the new case in the form shown
                below. Keep its <Name>id</Name>. At first its state can be{" "}
                <Name>working</Name>.
              </p>
              <p>
                If the shop has no customer with that address, the case still
                opens, but only a reply can come of it, because it has no order.
              </p>
            </>
          ),
        },
        {
          id: "read",
          title: "Read a case",
          body: (
            <>
              <p>
                Send a GET request, here with the <Name>id</Name> in{" "}
                <Name>CASE_ID</Name>:
              </p>
              <Code label="Reading a case">{curlCase(origin)}</Code>
              <p>While a person is asked, the case looks like this:</p>
              <Code label="A case that waits for a person">
                {answerAt(caseExamples.waiting, origin)}
              </Code>
              <p>Once a person has refunded the order, like this:</p>
              <Code label="A closed case">
                {answerAt(caseExamples.closed, origin)}
              </Code>
              <p>
                {product.name} never writes to your customer. The text for them
                is in <Name>reply</Name> once the case is closed, and your own
                system has to deliver it.
              </p>
              <p>
                {product.name} does not call your system back. Outside a guest
                shop, people are told by mail that a case waits, but an answer
                can still take days. Read each open case once a minute at most,
                and stop at a final state.{" "}
                <Link
                  href="/docs/decides#mail"
                  prefetch={false}
                  className={link}
                >
                  When the mails come
                </Link>
              </p>
              <Names
                head={["Field", "What it holds"]}
                rows={[
                  {
                    name: "state",
                    means: (
                      <>
                        Where the case stands.{" "}
                        <a href="#states" className={link}>
                          What each state means
                        </a>
                      </>
                    ),
                  },
                  {
                    name: "action",
                    means: `What the shop did, once it has. \`type\` is ${types}. \`amountCents\` counts hundredths of \`currency\`, which is \`USD\` or \`INR\`. It is null for a replacement or a return label.`,
                  },
                  {
                    name: "reply",
                    means:
                      "The text for your customer. Null until the case is closed.",
                  },
                  {
                    name: "question",
                    means:
                      "What a person is asked, while the state is `waiting`. It can be null for a moment even then. Then read the case again.",
                  },
                  {
                    name: "openedAt",
                    means: "When the ticket came. All times are in UTC.",
                  },
                  {
                    name: "url",
                    means:
                      "The case in the app, for people who can sign in to your shop.",
                  },
                ]}
              />
              <p>
                The customer&rsquo;s message and address are never in the
                answer. The subject is, and a question or a reply can quote the
                customer.
              </p>
              <p>
                A key reads every case that was sent with any key of the same
                shop. A sample case, one that staff typed in and one of another
                shop get <Name>not_found</Name>.
              </p>
            </>
          ),
        },
        {
          id: "states",
          title: "What each state means",
          body: (
            <>
              <p>A final state never changes again.</p>
              <Names
                head={["State", "What it means"]}
                rows={caseStates.map((state) => ({
                  name: state,
                  under: states[state].final ? "Final" : "Can change",
                  means: states[state].means,
                }))}
              />
            </>
          ),
        },
        {
          id: "again",
          title: "Send again safely",
          body: (
            <>
              <p>
                If you get a status of 500 or above, or no answer at all, send
                the same request again with the same{" "}
                <Name>Idempotency-Key</Name>. Until one try gets 201, the ticket
                may wait with nobody working on it. It opens no second case
                while the first can still be read. Keep trying for a few
                minutes: after a fault, the first tries can be refused for about
                a minute.
              </p>
              <p>
                You choose the <Name>Idempotency-Key</Name>, such as the
                ticket&rsquo;s number in your help desk. It has 1 to{" "}
                {ticketLimits.idempotencyKey} printable ASCII characters, and
                counts for the whole shop, whichever key you send with.
              </p>
              <p>
                The same ticket again gets status 201 and the case as it is now,
                with the header <Name>Idempotent-Replayed: true</Name>. Another
                ticket under the same <Name>Idempotency-Key</Name> gets{" "}
                <Name>key_reused</Name>.
              </p>
              <p>
                If an API key leaks, revoke it and give new tickets an{" "}
                <Name>Idempotency-Key</Name> with a new prefix. Whoever had the
                key can have used up the ones that are easy to guess.
              </p>
            </>
          ),
        },
        {
          id: "errors",
          title: "Errors",
          body: (
            <>
              <p>
                An error has a code and a sentence. Two kinds come without them:
                an error of the host, such as 502 or 504, and a plain 404 or 405
                for an address or a method that does not exist.
              </p>
              <Code label="An error">
                {JSON.stringify(
                  { error: "bad_key", message: apiErrors.bad_key.message },
                  null,
                  2,
                )}
              </Code>
              <Names
                head={["Code and status", "What it means"]}
                rows={(Object.keys(apiErrors) as ApiErrorCode[]).map(
                  (code) => ({
                    name: code,
                    under: String(apiErrors[code].status),
                    means: (
                      <>
                        <p>{apiErrors[code].message}</p>
                        <p className="text-slate">{errorAdvice[code]}</p>
                      </>
                    ),
                  }),
                )}
              />
            </>
          ),
        },
        {
          id: "limits",
          title: "Limits",
          body: (
            <>
              <p>
                Each key may make {keyLimits.perMinute} requests a minute, both
                addresses counted together. Above that you get{" "}
                <Name>too_many_requests</Name>, and the header{" "}
                <Name>Retry-After</Name> says how many seconds to wait.
              </p>
              <p>
                A shop can have {keyLimits.active} active keys. A guest shop has{" "}
                {keyLimits.guestActive} at a time, and {keyLimits.guestEver} in
                all.
              </p>
              <p>
                A guest shop opens {guestLimits.cases} cases, sample cases and
                tickets together. After {guestLimits.hours} hours it is deleted
                with its keys and cases. Any other shop takes as many tickets a
                month as its plan covers. Sample cases do not count.{" "}
                <Link href="/docs/plans" prefetch={false} className={link}>
                  Plans
                </Link>
              </p>
            </>
          ),
        },
        {
          id: "store",
          title: "In a shop with its own store",
          body: (
            <>
              <p>
                A shop can be invited to connect its Shopify store. None has
                been invited yet, and every other shop has the sample customers
                and orders.{" "}
                <Link
                  href="/docs/recorded#missing"
                  prefetch={false}
                  className={link}
                >
                  What is not here yet
                </Link>
              </p>
              <p>
                {product.name} looks the sender up in that store. A person
                approves every reply there, and every refund and cancellation
                before {product.name} makes it in Shopify.
              </p>
              <p>
                The customer&rsquo;s address and messages, and the reply, are
                deleted {KEPT.endedDays} days after the last thing that happened
                in a case that has ended, or a little later. If the shop leaves,
                it is sooner. From then on reading the case gets{" "}
                <Name>not_found</Name>, so keep in your own system what you
                need. The same ticket sent again after that opens a new case.{" "}
                <Link href="/privacy#store" prefetch={false} className={link}>
                  What is copied, and when it is deleted
                </Link>
              </p>
            </>
          ),
        },
      ]}
    />
  );
}
