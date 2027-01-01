import type { Metadata } from "next";
import Link from "next/link";
import { keyLimits } from "@/api/facts";
import { KEPT } from "@/daily/kept";
import { guestLimits } from "@/guest/limits";
import { modelOn, paymentsAre } from "@/lib/env";
import { product } from "@/lib/product";
import { contact } from "@/site/contact";
import { copiedOrders, shownDays } from "@/site/docs";
import { link, Part } from "../part";

export const metadata: Metadata = {
  title: "Privacy",
  description: "What this site keeps about you, and for how long.",
};

const list = "list-disc space-y-1 pl-6 marker:text-slate";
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

      <Part title="Who is behind this">
        <p>
          This site is run by {contact.name}.{" "}
          <Link href="/contact" prefetch={false} className={link}>
            Contact
          </Link>{" "}
          has the address, the phone number and the email address.
        </p>
      </Part>

      <Part id="store" title="When a shop connects its store">
        <p>
          A shop can be invited to connect its Shopify store. This holds once it
          has, also for its customers, who never signed up here. From any other
          shop the site copies no orders and no customers.
        </p>
        <p>
          When the shop brings a customer&rsquo;s message here, the site keeps
          the message, its subject and the email address it came from. It looks
          that address up in the shop&rsquo;s store. If it finds a customer, it
          copies:
        </p>
        <ul className={list}>
          <li>
            their name, their email address, their number at Shopify, and since
            when the store has known them
          </li>
          <li>
            up to {copiedOrders} of their orders from the last {shownDays} days,
            with the items, prices, parcels and refunds, and the last four
            digits of the card
          </li>
        </ul>
        <p>
          It does not ask for a street address, a phone number or the notes on
          an order or a customer. It reads the note on a refund and on a
          cancellation, to find those it made itself, and keeps neither. The
          orders are copied again while the message is worked on. {product.name}{" "}
          no longer works on an order that Shopify shows no more, but its copy
          stays until the deletion below.
        </p>
        <p>
          {modelOn()
            ? "On the Team plan, AI models also work on a message."
            : "AI models could also work on a message. On this site that is switched off."}{" "}
          <a href="#ai" className={link}>
            {modelOn() ? "What Anthropic gets" : "What Anthropic would get"}
          </a>
        </p>
        <p>
          Once a person has approved it, {product.name} refunds or cancels an
          order in Shopify. For both it sends the number of the order at Shopify
          and a note. For a refund it also sends the items and how many of each,
          the amount, the payment it goes back to with the name of its provider,
          that nothing goes back into stock, and a key, so that a repeated
          request counts once. The key is the number in the note and the time.
          For a cancellation it also sends that the customer asked for it, that
          the items go back into stock, and that the money goes back to the
          payment.
        </p>
        <p>
          The note is the name {product.name} and a random number of ours, and
          says nothing about the customer. The note stays in Shopify, and so
          does the reason that the customer asked for a cancellation. Shopify is
          told not to write to the customer about it.
        </p>
        <p>
          Everyone who works in the shop&rsquo;s workspace can read this, and so
          can the site&rsquo;s owner. The workspace&rsquo;s People page lists
          who works there, and an admin can remove somebody there. An admin can
          download the messages, the addresses they came from and the replies.
          If the shop&rsquo;s own system sent the message, it can ask for the
          subject and the reply. Whoever works there can also let an AI app of
          their own read the workspace. It gets no name, no address and no
          message of a customer, but it does get the numbers of orders and what
          was done for them.{" "}
          <a href="#apps" className={link}>
            What an AI app gets
          </a>
        </p>
        <p>
          Neon and Vercel store all of this for the site, and{" "}
          <a href="#hosts" className={link}>
            can hold a copy for a short time
          </a>{" "}
          after it is deleted.
        </p>
        <p>
          When the store is connected, the site reads the email addresses of up
          to ten customers to see that it can, and keeps none of them. It keeps
          who last set out to connect the store, who confirmed the shop&rsquo;s
          policy, and when. The access to the store is stored encrypted, and
          deleted once the site learns that Shopify has ended it.
        </p>
        <p>
          Customers&rsquo; names, addresses and messages, the replies to them,
          the reasons that staff typed, and the names of items in an order that
          are no product of the store, such as one typed by hand, are deleted
          without anybody asking:
        </p>
        <ul className={list}>
          <li>
            {KEPT.endedDays} days after the last thing that happened in a case
            that has ended
          </li>
          <li>
            {KEPT.removedHours} hours after Shopify tells the site that the shop
            removed the app, and refuses the site&rsquo;s access
          </li>
          <li>
            {KEPT.lostDays} days after Shopify says only that the access has
            ended, as when that message never arrives
          </li>
        </ul>
        <p>
          The last two do not count if the shop connects again before that. The
          deletion runs once a day, and what it does not get to goes some days
          later. While the store is connected, also when Shopify has frozen it,
          a case that has not ended keeps its customer&rsquo;s words, however
          old it is. If a customer has several cases, the name, the address and
          the copied orders go with the last of them.
        </p>
        <p>This stays until the shop deletes its workspace:</p>
        <ul className={list}>
          <li>
            the number of the case, its times, how it ended and what the models
            for it cost
          </li>
          <li>
            what was proposed and done, with the amount, the number of the order
            and its items
          </li>
          <li>
            how the order stood when {product.name} asked: its state, the day it
            was delivered, and what had been refunded or given for it
          </li>
          <li>who decided what and when, and why {product.name} asked</li>
          <li>
            the customer&rsquo;s number at Shopify and since when the store has
            known them
          </li>
          <li>
            an order on which {product.name} did something for a case, with its
            items, parcels and refunds and the last four digits of the card
          </li>
          <li>the products that were in an order</li>
        </ul>
        <p>
          A shop can also save an answer for the next case like it. It can quote
          a customer, and stays until the workspace is deleted, also when the
          shop has stopped using it.
        </p>
        <p>
          If you are a customer of a shop and want to know what is kept about
          you, or have it deleted earlier, ask the shop. It decides, and we help
          it.
        </p>
        <p>
          To have a customer deleted, the shop writes to the email address on
          the{" "}
          <Link href="/contact" prefetch={false} className={link}>
            Contact page
          </Link>{" "}
          and says which store and which customer. We then delete by hand their
          name, their email address, their messages, the replies to them, the
          reasons that staff typed, the names of items that are no product of
          the store, and their copied orders. What is listed above as staying
          stays, such as an order on which {product.name} did something. Saved
          answers stay too. An order that another customer&rsquo;s case rests on
          goes with that case. Cases that are still open have to be finished
          first. What the host stored of these cases goes with the next daily
          run.
        </p>
      </Part>

      <Part id="ai" title="What goes to Anthropic">
        <p>
          AI models can read a customer&rsquo;s message and orders, and draft
          what to do. The models are run by Anthropic. This is only for a shop
          that has connected its store and is on the Team plan. For any other
          shop {product.name} sends it nothing.{" "}
          {modelOn()
            ? "On this site that is switched on."
            : `On this site that is switched off, so ${product.name} sends nothing to Anthropic, and a person at the shop works on each message.`}
        </p>
        <p>For each message that the models work on, Anthropic gets:</p>
        <ul className={list}>
          <li>the message, its subject and the email address it came from</li>
          <li>
            whether that address belongs to a customer of the shop, and the
            customer&rsquo;s newest orders as copied above: the number, the day
            and the state of each, its total, what was refunded, and what was in
            it
          </li>
          <li>
            of the orders that are read in full, also who delivered the parcel,
            when it was due and when it came, and for each item its numbers,
            what was paid, what it costs today and whether it was on final sale
          </li>
          <li>
            what was done for such an order before, how much it was and when: a
            refund, store credit, a replacement, a return label or a
            cancellation
          </li>
          <li>the shop&rsquo;s name, its policy and its limits</li>
          <li>
            the shop&rsquo;s saved answers that may fit, which can quote another
            customer
          </li>
          <li>
            what a person at the shop answers to a question about the case, and
            why they say no to a draft, in their own words, and what changed on
            the order since
          </li>
          <li>
            what the models wrote on the case before, such as a draft of the
            reply
          </li>
        </ul>
        <p>
          The site does not send the customer&rsquo;s name from Shopify, their
          number at Shopify or the digits of the card. What the message itself
          says is sent as it stands.
        </p>
        <p>
          Anthropic says that it deletes what it got, and what its models wrote,{" "}
          <a
            href="https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data"
            className={link}
          >
            within 30 days
          </a>
          . It keeps them longer where the law asks for it. Where they are
          flagged for breaking its rules, it keeps them for up to 2 years, and
          the trust and safety scores it gave them for up to 7. By default it{" "}
          <a
            href="https://privacy.claude.com/en/articles/7996868-is-my-data-used-for-model-training"
            className={link}
          >
            does not train its models on them
          </a>
          .
        </p>
        <p>
          Claude is run by Anthropic too. If somebody connects it as an AI app
          of their own, what it reads goes there, from any workspace.{" "}
          <a href="#apps" className={link}>
            What an AI app gets
          </a>
        </p>
        <p>
          The deletion described above does not reach what Anthropic keeps. The
          models&rsquo; own words also stay in the case here, and are deleted
          with the customer&rsquo;s.
        </p>
        <p>
          For each month in which models worked for a shop, the site keeps the
          most that this can have cost, beside the random id of the workspace.
          It says nothing about a customer. It stays after the workspace is
          deleted, because it counts towards the limit for the whole site.
        </p>
      </Part>

      <Part id="apps" title="When somebody connects an AI app">
        <p>
          Anyone with an account and a workspace can let an AI app of their own
          read that workspace. What the app reads then goes to the company
          behind it. Whoever connects the app chooses that company, and we do
          not. A deletion here does not reach what that company keeps.
        </p>
        <p>
          In a workspace that was made for a Shopify store, the names and
          addresses of customers, and what they wrote, are left out, and so is
          every text that can quote them. What does leave is the number of an
          order, what was done or would be done, the amount, the state and the
          dates of a case, why a person was asked, what they answered and when,
          and the shop&rsquo;s policy and limits. Of a saved answer it is when
          it was saved and is due for review, whether it counts and how often it
          was used. Each comes with the link to its page here. Somebody who can
          also open the shop&rsquo;s orders can find the customer by the number
          of an order.
        </p>
        <p>
          From any other workspace the app gets everything whole. That includes
          the name or address of each customer and what they wrote, also in a
          ticket that somebody sent there.
        </p>
        <p>
          From every workspace the app also gets two random ids, of whoever
          connected it and of their sign-in, and no name or address of theirs.
        </p>
        <p>Of the apps that you connect the site keeps:</p>
        <ul className={list}>
          <li>
            the address and the name of the app, and what else it publishes
            about itself
          </li>
          <li>
            what you let it do, when you connected it and the day it was last
            used
          </li>
          <li>
            what the app gets its access with, only as a hash or encrypted,
            until 30 days after the app last renewed it or a little longer
          </li>
          <li>
            how many calls your apps made in a minute, and how many sample cases
            the apps in a workspace started in a day
          </li>
        </ul>
        <p>
          This is kept until you press Disconnect on the Account page, or your
          account or the workspace is deleted. Signing out does not end it. It
          also ends if this site gets another address. The counts go by
          themselves, as{" "}
          <a href="#counting" className={link}>
            said below
          </a>
          .
        </p>
        <p>
          What an app publishes about itself is kept from the moment you open
          the page to connect it, also if you do not go on. A daily run deletes
          it once nobody has the app connected and it has been stored for more
          than a day.
        </p>
        <p>
          <Link href="/docs/mcp" prefetch={false} className={link}>
            How to connect an app, and what it can ask for
          </Link>
        </p>
      </Part>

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
          An account holds your email address, the passkeys you add, the AI apps
          you connect, and your workspace with what you do in it. Each sign-in
          records your IP address and your browser&rsquo;s name.
        </p>
        <p>
          If you are invited, the site keeps your address and when you were
          invited. The invitation is deleted with your account, or when it is
          taken back. An invitation to work for a store also holds which store
          and your role. It is deleted when you open the store&rsquo;s
          workspace, and the workspace keeps your role from then on.
        </p>
        <p>
          Asking for a sign-in link stores your address in our database at once,
          even if you are not invited or never use the link. That record is
          removed at a later clean-up, or with your account. Only someone who is
          invited or has an account is sent one. Resend sends it, so it gets
          your address too.
        </p>
        <p>
          A sign-in record is deleted when you sign out. Otherwise it can stay
          as long as the account, even after it has expired.
        </p>
        <p>
          An account is kept until you delete it on its Account page. This also
          deletes the workspace, with its orders, cases, answers, keys, settings
          and plan. The other people in the workspace keep their accounts. If
          the workspace was made for a Shopify store, you can also delete only
          your account, unless you are the last admin. An admin there can delete
          yours, by removing you from the workspace. Before an account is
          deleted, an admin can{" "}
          <Link href="/docs#leave" prefetch={false} className={link}>
            download the workspace&rsquo;s plan, limits, policy, answers and
            cases
          </Link>
          . If you have no workspace, the button is on the page that asks you to
          name or open one.
        </p>
        <p>
          Your sign-in goes at once, with your passkeys, your sign-in records,
          the connections of your AI apps and any sign-in link you never used.
          What the hosts still keep is at the end of this page.
        </p>
        <p>
          If a workspace you worked in stays, your user id stays there beside
          what you did and the mails you were sent. It is a random id. If the
          workspace was made for a Shopify store, your name and email address
          stay with it, also when the store is not connected, so that the shop
          can see who decided what and who made a key. They are deleted with the
          workspace. In any other workspace the id leads to nobody once your
          account is deleted.
        </p>
        <p>
          Everyone in a workspace that was made for a Shopify store can see the
          email address of everyone else in it.
        </p>
        <p>
          If you cannot sign in, ask for the deletion. Ask too if your workspace
          was not made for a Shopify store and you are not an admin of it. Write
          to{" "}
          <a href={`mailto:${contact.email}`} className={link}>
            {contact.email}
          </a>
          .
        </p>
      </Part>

      <Part title="Mails about cases">
        <p>
          When a case waits for an answer, the site mails the approvers and
          admins of its workspace. Each of them can turn this off on the Account
          page. Guests get no mail.{" "}
          <Link href="/docs/decides#mail" prefetch={false} className={link}>
            When the mails come
          </Link>
        </p>
        <p>
          Such a mail says why the case waits. If there is a draft, it says what
          would be done, and the amount, if money moves. It does not name the
          customer or the order, or quote the message.
        </p>
        <p>
          The site keeps whether you want these mails. For each one it keeps
          whom it was for, which question it was about, whether it was the first
          or the reminder, and when the site set out to send it. This is deleted
          with the workspace.
        </p>
        <p>
          When Shopify ends the site&rsquo;s access to a store, or the shop
          removes the app there, the site mails every admin of its workspace
          once, also those who turned the other mails off. That mail names the
          store, and no customer and no order. The site keeps when it was sent
          and, until all of them have gone out, who got one.
        </p>
        <p>
          Resend sends these mails and the sign-in links. It gets your address
          and the text, and keeps sent mail for 30 days, also when you delete
          your account before that.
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
          with the shop. In a shop with a store of its own, what came with a
          ticket is deleted earlier,{" "}
          <a href="#store" className={link}>
            as said above
          </a>
          .
        </p>
      </Part>

      <Part id="plans" title="Plans and payment">
        <p>
          {paymentsAre() === "live"
            ? "Team is paid through Razorpay."
            : "The plans are a test. Razorpay runs in test mode, and no money moves."}{" "}
          A guest shop cannot change its plan, so Razorpay is told nothing about
          it.
        </p>
        <p>
          When an admin presses Start Team, the site asks Razorpay for a
          subscription to that plan. It does not say who you are or which
          workspace it is for.
        </p>
        <p>
          You pay on Razorpay&rsquo;s own page. Opening it shows Razorpay your
          IP address, as with any site. Whatever you type there goes to
          Razorpay, and this site keeps none of it. What Razorpay sends to the
          site can hold your email address, your phone number and how you paid,
          such as the last digits of the card. The site does not store or log
          any of it.
          {paymentsAre() === "test" && " Never type a real card."}
        </p>
        <p>
          For each subscription the site keeps Razorpay&rsquo;s id for it, its
          state, whether it is a test, the end of the paid month and the link to
          Razorpay&rsquo;s page. It also keeps when the subscription was made,
          when Razorpay was last asked about it, when it was asked to end it,
          and when it said yes. It does not keep who pressed the button. This is
          deleted with the workspace.
        </p>
        <p>
          Once you delete the workspace, the site cancels its subscription at
          Razorpay, about a minute later. If Razorpay does not answer, the site
          tries again a few times, and after that every day, and when a visitor
          opens a guest shop an hour or more later. Until that is done, it keeps
          the subscription&rsquo;s id and whether it is a test.{" "}
          {paymentsAre() === "live"
            ? "One from the time when payments were a test is not cancelled."
            : "Once payments are real, one that was a test is not cancelled."}{" "}
          Nobody is charged for it.
        </p>
        <p>
          The site cannot delete what Razorpay itself keeps.{" "}
          <a href="https://razorpay.com/privacy/" className={link}>
            Razorpay&rsquo;s privacy policy
          </a>{" "}
          covers that.
        </p>
        <p>
          While Razorpay looks at the site, its reviewers share one username,
          one password and one shop. Each sign-in records the IP address and the
          browser&rsquo;s name. Afterwards that shop is deleted, and these
          records with it.
        </p>
      </Part>

      <Part id="counting" title="Cookies and counting">
        <p>
          Cookies here are only for signing in. The site has no advertising or
          analytics scripts.
        </p>
        <p>
          To limit repeated tries, the site counts calls to its sign-in service
          by IP address, with the time of the last one. Only looking at this
          site is not counted. After {tries} tries at a guest shop, an address
          must wait a day. In the same way the site counts how many AI apps that
          are new to it an address brought in a day. The site also counts the
          sign-in links sent to one email address in a day, under a code made
          from that address. An old count is removed when someone tries again
          after about a day, so it can stay longer.
        </p>
      </Part>

      <Part id="hosts" title="What the hosts keep">
        <p>
          The sample shop calls no AI model. What the agent says there was
          recorded earlier.
        </p>
        <p>
          The database is with Neon. A deleted shop or account, and what was
          deleted of a customer, can still be restored by the site&rsquo;s owner
          for up to 6 hours.
        </p>
        <p>
          Each case is worked by a run at Vercel, which keeps what the run was
          told and found, encrypted, while the run is going or waiting. For a
          guest shop, and for a shop with a store of its own, that is deleted
          when the run ends. For any other account it is deleted within 66 days
          after.
        </p>
        <p>
          Once you delete the account, its runs are ended and this is deleted
          within minutes. If that fails, it is tried again every day, and when a
          visitor opens a guest shop an hour or more later. For runs that began
          on 25 December 2026 or before, the 66 days still hold.
        </p>
        <p>
          A copy can stay in Vercel&rsquo;s encrypted backups for a short time
          after it is deleted.
        </p>
        <p>
          Resend keeps sent mail for 30 days, also after an account is deleted.
        </p>
        <p>
          Vercel keeps the ids, times and states of runs, and the names of their
          steps, for up to a year, also after a shop or an account is deleted.
          It also logs requests, which can include the address asked for, your
          IP address and your browser&rsquo;s name. The site&rsquo;s owner can
          read those logs for 1 hour.{" "}
          <a href="https://vercel.com/legal/privacy-notice" className={link}>
            Vercel&rsquo;s privacy notice
          </a>{" "}
          covers what Vercel does with them.
        </p>
      </Part>
    </div>
  );
}
