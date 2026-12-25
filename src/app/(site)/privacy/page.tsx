import type { Metadata } from "next";
import type { ReactNode } from "react";
import { keyLimits } from "@/api/facts";
import { guestLimits } from "@/guest/limits";
import { product } from "@/lib/product";

export const metadata: Metadata = {
  title: "Privacy",
  description: "What this site keeps about you, and for how long.",
};

const link = "text-carbon underline underline-offset-4 hover:no-underline";
// As on the guest button.
const tries = ({ 5: "five" } as const)[guestLimits.perDay];

// Every sentence here rests on the code or on the host's own documentation.
export default function Privacy() {
  return (
    <div className="max-w-prose">
      <h1 className="text-3xl font-semibold">Privacy</h1>
      <p className="mt-3">
        What this site keeps about you. The sample shop is made up: its
        customers, orders and messages too. A ticket sent with an API key is
        whatever its sender puts in it.
      </p>

      <Part title="A guest shop">
        <p>Opening one asks for no name and no email address.</p>
        <p>
          It holds a sample shop, what you do in it, and your sign-in. The
          sign-in records your internet (IP) address and your browser&rsquo;s
          name.
        </p>
        <p>
          It also holds what you type, such as a reply you change or why you
          decline. Don&rsquo;t type anything personal.
        </p>
        <p>
          It is deleted after {guestLimits.hours} hours, or at once when you
          close it on its Account page.
        </p>
      </Part>

      <Part title="An account">
        <p>
          An account holds your email address, the passkeys you add, and your
          workspace with what you do in it. Each sign-in records your IP address
          and your browser&rsquo;s name.
        </p>
        <p>
          Asking for a sign-in link stores your address in our database at once,
          even if you never use the link. That record is removed at a later
          clean-up. Resend sends the link, so it gets your address too.
        </p>
        <p>
          An account is kept until you ask for its removal. A sign-in record is
          deleted when you sign out. Otherwise it can stay, even after it has
          expired.
        </p>
        <p>
          To ask privately you need a GitHub account: open the{" "}
          <a href={`${product.repo}/security`} className={link}>
            Security tab on GitHub
          </a>{" "}
          and choose Report a vulnerability.
        </p>
      </Part>

      <Part title="An API key">
        <p>
          For each key a shop makes, the site keeps its name, its first{" "}
          {keyLimits.prefix} characters, who made it, and when it was made, last
          used and revoked. Apart from those characters it keeps only a hash of
          the key, which cannot be turned back into it. To hold a key to{" "}
          {keyLimits.perMinute} requests a minute, it counts them.
        </p>
        <p>
          Every ticket sent with a key is kept in the shop as a case, with the
          customer&rsquo;s email address, the subject and the message. The
          Idempotency-Key it was sent under is kept too. The sender chooses that
          one, so it may name an order or a person.
        </p>
        <p>
          A revoked key stays in the shop&rsquo;s list. All of this is deleted
          with the shop.
        </p>
      </Part>

      <Part title="Cookies and counting">
        <p>
          Cookies here are only for signing in. The site has no advertising or
          analytics scripts.
        </p>
        <p>
          To limit repeated tries, the site counts calls to its sign-in service
          by IP address, with the time of the last one. Only looking at this
          site is not counted. After {tries} tries at a guest shop, an address
          must wait a day. An old count is removed when someone tries again
          after about a day, so it can stay longer.
        </p>
      </Part>

      <Part title="What the hosts keep">
        <p>
          The site calls no AI model. What the agent says in the shop was
          recorded earlier.
        </p>
        <p>
          The database is with Neon. A deleted shop or account can still be
          restored by the site&rsquo;s owner for up to 6 hours.
        </p>
        <p>
          Each case is worked by a run at Vercel, which keeps what the run was
          told and found, encrypted, while the run is going or waiting. For a
          guest shop that is deleted when the run ends. For an account it is
          deleted within 66 days after. A copy can stay in Vercel&rsquo;s
          encrypted backups for a short time after that.
        </p>
        <p>
          Vercel keeps the ids and times of runs for up to a year. It also logs
          requests, which can include the address asked for, your IP address and
          your browser&rsquo;s name. The site&rsquo;s owner can read those logs
          for 1 hour.{" "}
          <a href="https://vercel.com/legal/privacy-notice" className={link}>
            Vercel&rsquo;s privacy notice
          </a>{" "}
          covers what Vercel does with them.
        </p>
      </Part>
    </div>
  );
}

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="mt-10">
    <h2 className="text-xl font-semibold">{title}</h2>
    <div className="mt-2 space-y-3">{children}</div>
  </section>
);
