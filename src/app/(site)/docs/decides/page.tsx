import Link from "next/link";
import { guestLimits } from "@/guest/limits";
import { product } from "@/lib/product";
import { REVIEW_DAYS } from "@/memory/answers";
import {
  mailAfterMinutes,
  mailsADay,
  remindAfterHours,
  siteMailsADay,
  undoSeconds,
} from "@/site/docs";
import { gateRules, heldTo, jobs } from "@/site/facts";
import { DocsPage, link, metadataOf } from "../parts";
import { Reach } from "./reach";

export const metadata = metadataOf("/docs/decides");

export default function Decides() {
  return (
    <DocsPage
      href="/docs/decides"
      lead={
        <p>
          Models read and draft. Code decides what may go out. A person has the
          last word.
        </p>
      }
      parts={[
        {
          id: "who",
          title: "Who does what",
          body: (
            <dl className="space-y-4">
              <div>
                <dt className="font-semibold">Models</dt>
                <dd>
                  They read the ticket, the customer&rsquo;s orders and the
                  policy, and draft one action with a reply. They cannot carry
                  it out.
                </dd>
              </div>
              <div>
                <dt className="font-semibold">Code</dt>
                <dd>
                  One part, called the gate, checks the draft against the rules
                  below. Another part, called the executor, carries out what was
                  let through.
                </dd>
              </div>
              <div>
                <dt className="font-semibold">A person</dt>
                <dd>
                  An approver or an admin. They can approve the draft, change
                  it, decline it or take the case over. If there is no draft,
                  they can write the action and the reply themselves, or press
                  Answer, and the agents read it and carry on. Where no model
                  can carry on, as when none is connected, there is no Decline
                  and no Answer.
                </dd>
              </div>
            </dl>
          ),
        },
        {
          id: "access",
          title: "Who can touch what",
          body: (
            <>
              <p>
                {product.name} is not one model. It has{" "}
                {Object.keys(jobs).length} roles, each a model with its own job,
                and together they are called the crew. Each is given a part of
                the case, and none of them can move money.
              </p>
              <Reach />
              <p>
                Yes means that it is sent the thing itself, word for word, or
                reads it from the shop. Without a yes, it hears at most what
                another role reports. So the Supervisor works from
                Intake&rsquo;s form and from what Records found.
              </p>
              <p>
                When Intake flags words that give orders, code takes them out of
                the form the other roles get. Only code gets them, to show a
                person. Intake is told to keep them out of the rest of its form,
                but it is a model and can slip.
              </p>
            </>
          ),
        },
        {
          id: "rules",
          title: "The rules, in order",
          body: (
            <>
              <p>
                The first rule that applies stops the draft, and a person is
                asked. If none applies, the draft goes out alone. The amounts
                here are{" "}
                <Link href="/docs/limits" prefetch={false} className={link}>
                  the ones a shop starts with
                </Link>
                .
              </p>
              <ol className="space-y-4">
                {gateRules.map(({ rule, stops, on }, i) => (
                  <li key={rule} className="grid grid-cols-[2rem_1fr]">
                    <span className="font-semibold">{i + 1}</span>{" "}
                    <div>
                      <p>{stops}</p>
                      <p className="mt-0.5 text-sm text-slate">{heldTo[on]}</p>
                    </div>
                  </li>
                ))}
              </ol>
              <p>
                When a person approves, only the first rule still holds: what
                the shop&rsquo;s system refuses cannot go out.
              </p>
              <p>
                A case can also reach a person without a draft, such as when no
                model is connected, when the month&rsquo;s AI is used up or when
                the models get stuck.
              </p>
              <p>
                In a connected store, while AI is switched on, a person can
                still press Answer or Decline where the month&rsquo;s AI is used
                up, the plan has none or the AI is stopped for a time. If there
                is AI again when they do, the agents go on. If not, the case
                comes back to a person.
              </p>
              <p>
                Some of these rules act on what the models report. What the
                models miss, the gate can miss too. That is how{" "}
                <a href="/results#m34" className={link}>
                  one ticket in the tests
                </a>{" "}
                went wrong.
              </p>
            </>
          ),
        },
        {
          id: "answers",
          title: "What a saved answer does",
          body: (
            <>
              <p>
                A saved answer settles one kind of question, and only where its
                conditions hold. It never raises a limit or switches off another
                rule: a refund above the shop&rsquo;s limit asks every time.
              </p>
              <dl className="space-y-4">
                <div>
                  <dt className="font-semibold">Saved</dt>
                  <dd>
                    A person decides a case, reads the conditions and presses
                    Save. Without that press nothing is remembered.
                  </dd>
                </div>
                <div>
                  <dt className="font-semibold">Used</dt>
                  <dd>
                    Where it is used, nobody is asked that question, and the
                    case&rsquo;s steps name the answer.
                  </dd>
                </div>
                <div>
                  <dt className="font-semibold">Looked at again</dt>
                  <dd>
                    After {REVIEW_DAYS} days it is no longer used, and after a
                    policy change it is no longer used for cases under the new
                    policy. {product.name} asks again until a person confirms it
                    or gives a new answer.
                  </dd>
                </div>
                <div>
                  <dt className="font-semibold">Stopped</dt>
                  <dd>
                    A person can stop it at any time, and cases like it are
                    asked again. What was already done stays done.
                  </dd>
                </div>
              </dl>
            </>
          ),
        },
        {
          id: "mail",
          title: "When a question waits",
          body: (
            <>
              <p>
                When a question has waited {mailAfterMinutes} minutes,{" "}
                {product.name} mails the approvers and admins of the shop. If
                nobody has answered {remindAfterHours} hours after that, it
                mails them once more. {product.name} never takes silence for a
                yes.
              </p>
              <p>
                The mail says why the case waits and has a link to the question.
                If there is a draft, it says what would be done, and the amount,
                if money moves. It leaves out the customer, the order number and
                the message.
              </p>
              <p>
                Nobody can decide from the mail. The link leads to the app, and
                it takes a sign-in to answer there.
              </p>
              <p>
                Each person can turn these mails off on their Account page, and
                on again. Turned on again, they may leave out a case that
                already waits. One person gets {mailsADay} of these mails a day
                at most. The whole site sends at most {siteMailsADay} of these
                mails a day. A day starts at midnight UTC. Even if no mail
                arrives, the case waits in the app.
              </p>
              <p>
                When a store loses its access at Shopify, every admin of it gets
                one mail about that, also with these turned off. It counts among
                the same {siteMailsADay}.
              </p>
              <p>
                A guest shop sends none. An account on this site is by
                invitation for now.{" "}
                <Link
                  href="/docs/recorded#missing"
                  prefetch={false}
                  className={link}
                >
                  What is not here yet
                </Link>
              </p>
            </>
          ),
        },
        {
          id: "undo",
          title: "Undo, and a last look",
          body: (
            <>
              <p>
                An approved action waits {undoSeconds} seconds before it goes
                out. Press <strong>Undo</strong> in that time and it does not.
                The case then asks what should happen instead. A guest shop has{" "}
                {guestLimits.undos} undos.
              </p>
              <p>
                Right before an action goes out, {product.name} looks at the
                order once more. If the order has changed since the action was
                allowed, nothing goes out and a person is asked again. This is
                not one of the rules above. It also holds for what a person
                approved, but not for a plain reply, nor for what staff did in
                Shopify themselves.
              </p>
              <p>
                What the gate let through alone waits as long, without an Undo
                button. It must pass the rules a second time.
              </p>
            </>
          ),
        },
        {
          id: "stop",
          title: "Stop all runs",
          body: (
            <>
              <p>
                An admin can press <strong>Stop all runs</strong> on any screen
                of the app. From then on, no action that has not begun goes out.
                Tickets still come in, drafts are still written and questions
                can still be answered.
              </p>
              <p>
                When an admin resumes them, what a person approved goes out,
                unless its order has changed. What the gate had let through must
                pass the rules again.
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
                A shop can be invited to connect its Shopify store. Every draft
                goes to a person there, a plain reply too. Once a person has
                approved a refund or a cancellation, {product.name} makes it in
                Shopify. The money goes back to the payment that the order was
                paid with, and Shopify is told not to write to the customer.
              </p>
              <p>
                Store credit, a replacement and a return label are done by your
                staff in Shopify. For these the button that approves reads{" "}
                <strong>Done in Shopify</strong>. It writes down what was done,
                closes the case and releases the reply. The order is not
                compared then, because staff have just changed it.
              </p>
              <p>
                When a person approves anything else, {product.name} asks
                Shopify for the order once more. It does so again right before a
                refund or a cancellation, and before a reply if its copy is
                older than a minute by then. If the order that this is about has
                changed, a person is asked again. Where it is not clear which
                order that is, nothing is compared. Nor is a reply that the
                person wrote.
              </p>
              <p>
                On the <strong>Orders</strong> page an admin reads how many
                cases {product.name} would have done alone, and in how many of
                them a person decided otherwise.
              </p>
              <p>
                Whoever runs this site can stop {product.name} for all these
                shops at once. Until that ends nothing can be approved there,
                except what staff did in Shopify themselves. Meanwhile no new
                case is read by a model, and a person gets it. What was approved
                and has not gone out yet comes back as a question. What had
                already been sent to Shopify is looked up, and not sent again. A
                person can still decline a draft or take a case over.
              </p>
            </>
          ),
        },
        {
          id: "twice",
          title: "Never paying twice",
          body: (
            <>
              <p>
                A case carries out one action at most. The executor writes down
                that it starts, acts, and writes down that it is done. If it is
                cut off in between, it asks the shop whether the action went
                through before it tries again. If the sample shop cannot say,
                the case is marked <strong>In doubt</strong> and a person has to
                look.
              </p>
              <p>
                In a connected store a person is asked whether it went out, with
                what Shopify shows. Neither answer sends anything to Shopify.
                &ldquo;It went out&rdquo; closes the case and releases its
                reply. After &ldquo;It didn&rsquo;t&rdquo; Shepley sends nothing
                more for the case. The person looks at the order in Shopify
                first, as it can still turn up, and does there what is still to
                do.
              </p>
              <p>
                Two cases about one order cannot refund the same item twice
                either. The sample shop refuses the second refund, whoever
                approved it. Store credit is not tied to an item, so two cases
                can each give some.
              </p>
              <p>
                In a connected store only one case at a time can have a refund
                or a cancellation on its way for an order. A second one waits
                until it is clear what became of the first. If that takes too
                long, or the first one changed the order, a person is asked
                again. After &ldquo;It didn&rsquo;t&rdquo; the other case is no
                longer held up, but its question says that the first refund can
                still turn up. If the other case was approved before that, it is
                asked about once more. The same goes for a first case whose
                messages were deleted before anybody could say what became of
                it.
              </p>
            </>
          ),
        },
      ]}
    />
  );
}
