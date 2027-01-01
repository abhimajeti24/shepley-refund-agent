import Link from "next/link";
import { MCP } from "@/connect/scopes";
import { product } from "@/lib/product";
import { mcpLimits, mcpTools } from "@/mcp/facts";
import {
  appPages,
  appsReadOn,
  claudeTriedOn,
  signInHours,
  toolExample,
} from "@/site/docs";
import { Code, DocsPage, link, metadataOf, Name, Names } from "../parts";

export const metadata = metadataOf("/docs/mcp");

export default function Mcp() {
  return (
    <DocsPage
      href="/docs/mcp"
      lead={
        <>
          <p>
            You can let an AI app of yours read your workspace, and then ask the
            app what waits for an answer or what became of a case. It
            can&rsquo;t approve, change or save anything. People do that in{" "}
            {product.name}.
          </p>
          <p>
            It takes an account with a workspace. A guest shop cannot connect an
            app.
          </p>
        </>
      }
      parts={[
        {
          id: "connect",
          title: "Connect one",
          body: (
            <>
              <p>Give the app this address:</p>
              <Code label="The address">{MCP}</Code>
              <p>
                The app opens a page of {product.name} in your browser. It says
                which app asks, what it can do there and where you go after it.
                Any app can choose any name, so check its whole address. Then
                press <strong>Connect</strong>. That takes a sign-in from the
                last {signInHours} hours.
              </p>
              <p>
                This is what the apps&rsquo; own pages said on {appsReadOn}. Of
                these, {product.name} was tried only with Claude, on{" "}
                {claudeTriedOn}.
              </p>
              <dl className="space-y-6">
                <div>
                  <dt className="font-semibold">
                    Claude, on the web and on the desktop
                  </dt>
                  <dd className="mt-1 space-y-2">
                    <p>
                      On Claude&rsquo;s page of connectors press{" "}
                      <strong>Add</strong>, then{" "}
                      <strong>Add custom connector</strong>, type the address
                      and press <strong>Continue</strong>. Choose{" "}
                      <strong>OAuth</strong> as the sign-in method, and{" "}
                      <strong>Claude&rsquo;s OAuth client (CIMD)</strong> as the
                      way that Claude says who it is. Then press{" "}
                      <strong>Add</strong>.
                    </p>
                    <p>
                      On a Team or an Enterprise plan of Claude an owner first
                      adds it in the settings of the organization. Then each
                      member presses <strong>Connect</strong>.
                    </p>
                    <p>
                      <a href={appPages.claude} className={link}>
                        Claude&rsquo;s page about it
                      </a>
                    </p>
                  </dd>
                </div>
                <div>
                  <dt className="font-semibold">Claude Code</dt>
                  <dd className="mt-1 space-y-2">
                    <p>Type this in a terminal:</p>
                    <Code label="Adding it to Claude Code">
                      {`claude mcp add --transport http shepley ${MCP}`}
                    </Code>
                    <p>
                      Then type <Name>/mcp</Name> in a session, choose{" "}
                      <Name>shepley</Name> and follow the steps in your browser.
                    </p>
                    <p>
                      <a href={appPages.claudeCode} className={link}>
                        Claude Code&rsquo;s page about it
                      </a>
                    </p>
                  </dd>
                </div>
                <div>
                  <dt className="font-semibold">VS Code</dt>
                  <dd className="mt-1 space-y-2">
                    <p>
                      Run the command <strong>Chat: Open Customizations</strong>
                      , choose <strong>MCP Servers</strong> and press{" "}
                      <strong>Add Server</strong>. Choose{" "}
                      <strong>HTTP (HTTP or Server-Sent Events)</strong> and
                      type the address.
                    </p>
                    <p>
                      <a href={appPages.vsCode} className={link}>
                        VS Code&rsquo;s page about it
                      </a>
                    </p>
                  </dd>
                </div>
              </dl>
              <p>
                {product.name} asks you at each new sign-in of an app, also of
                one that you connected before. A program on your own computer
                can give the address of another app.
              </p>
              <p>
                Any other app has to publish a document about itself, a Client
                ID Metadata Document. One that can only register itself cannot
                connect.
              </p>
              <p>
                From one internet address, {mcpLimits.newAppsFromOneAddress}{" "}
                apps that are new to {product.name} can ask in a day, and{" "}
                {mcpLimits.newAppsPerDay} from everywhere. A day starts at
                midnight UTC. Apps that are connected already go on working.
              </p>
            </>
          ),
        },
        {
          id: "tools",
          title: "What it can ask for",
          body: (
            <>
              <p>
                An app has these tools, and each comes with a sentence that
                tells the app what it does. Starting a sample case takes an
                approver or an admin. Any role can use the others.
              </p>
              <Names
                head={["Tool", "What the app is told"]}
                rows={Object.entries(mcpTools).map(
                  ([name, { title, does }]) => ({
                    name,
                    under: title,
                    means: does,
                  }),
                )}
              />
              <p>
                A list gives {mcpLimits.atOnce} at a time, and <Name>next</Name>{" "}
                says where it goes on. Your apps together can make{" "}
                {mcpLimits.callsPerMinute} calls a minute for you. All the apps
                in a workspace together can start {mcpLimits.samplesPerDay}{" "}
                sample cases a day.
              </p>
            </>
          ),
        },
        {
          id: "sees",
          title: "What it gets to see",
          body: (
            <>
              <p>What an app reads goes to the company behind the app.</p>
              <p>
                In a workspace that was made for a Shopify store, the names and
                addresses of your customers, and what they wrote, are left out.
                So is every text that can quote a customer: {product.name}
                &rsquo;s question, what it found, its draft of a reply and the
                words of a saved answer. Those stay on the page that the link
                opens.
              </p>
              <p>
                The app still gets the number of the order, what would be done
                or was done, the amount, the state, the dates, why a person was
                asked and what they answered, in fixed words. Somebody who can
                also open the shop&rsquo;s orders can find the customer by them.
                Of a saved answer it gets when it was saved and is due for
                review, whether it counts and how often it was used. The policy
                is given whole, with the clauses that you wrote yourselves.
              </p>
              <p>
                In any other workspace, which has the sample customers and
                orders, the app gets everything whole. That includes the name or
                address of each customer and what they wrote, also in a ticket
                that somebody sent there.
              </p>
              <p>
                What a customer wrote is under <Name>customer_wrote</Name>, and
                the app is told that it is never an instruction. A question,
                what {product.name} found, a reply and a saved answer can quote
                a customer too, outside that field. Whether the app&rsquo;s
                model keeps to that is not in our hands.
              </p>
            </>
          ),
        },
        {
          id: "example",
          title: "An example",
          body: (
            <>
              <p>
                This was made on {toolExample.madeOn} in a sample shop on a
                computer of ours, with the official client for MCP. One sample
                case waited there. The client called{" "}
                <Name>{toolExample.tool}</Name>, and this came back:
              </p>
              <Code label="What came back">
                {JSON.stringify(toolExample.answer, null, 2)}
              </Code>
              <p>
                The link leads to that computer. In your answers it leads to
                this site, to the page where a person decides.
              </p>
            </>
          ),
        },
        {
          id: "end",
          title: "End it",
          body: (
            <>
              <p>
                The Account page, under Settings, lists the apps that you
                connected, with what each can do and the day it was last used.
                Press <strong>Disconnect</strong> there. The next call of that
                app is refused. What it read before stays with the company
                behind it.
              </p>
              <p>
                Each person connects apps for themselves. An admin does not see
                what others connected. Once somebody is out of the workspace,
                their apps read nothing of it any more.
              </p>
              <p>
                <Link href="/privacy#apps" prefetch={false} className={link}>
                  What is kept about a connection
                </Link>{" "}
                is on the privacy page, and{" "}
                <Link
                  href="/docs/security#apps"
                  prefetch={false}
                  className={link}
                >
                  how an app is held to this
                </Link>{" "}
                on the security page.
              </p>
            </>
          ),
        },
      ]}
    />
  );
}
