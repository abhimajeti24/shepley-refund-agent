import { product } from "@/lib/product";
import { promises } from "@/site/facts";
import { DocsPage, link, metadataOf } from "../parts";

export const metadata = metadataOf("/docs/security");

export default function Security() {
  return (
    <DocsPage
      href="/docs/security"
      lead={
        <p>
          {product.name} makes these promises, and each has a test that anyone
          can read. A test shows that a promise held in the cases it tries. It
          is not a proof.
        </p>
      }
      parts={[
        {
          id: "promises",
          title: "The promises",
          body: (
            <ul className="space-y-6">
              {promises.map(({ text, file, test }) => (
                <li key={text}>
                  <p>{text}</p>
                  <p className="mt-1 text-sm text-slate">
                    &ldquo;{test}&rdquo;
                  </p>
                  <a
                    href={`${product.repo}/blob/main/${file}`}
                    className={`inline-flex min-h-11 items-center text-sm break-all ${link}`}
                  >
                    {file}
                  </a>
                </li>
              ))}
            </ul>
          ),
        },
        {
          id: "report",
          title: "More, and how to report a problem",
          body: (
            <p>
              <a
                href={`${product.repo}/blob/main/SECURITY.md`}
                className={link}
              >
                SECURITY.md
              </a>{" "}
              in the repository has the other promises, what is covered, and how
              to report a problem in private. The{" "}
              <a
                href={`${product.repo}/blob/main/docs/THREAT-MODEL.md`}
                className={link}
              >
                threat model
              </a>{" "}
              says who might attack, what stops them and what is left open.
            </p>
          ),
        },
      ]}
    />
  );
}
