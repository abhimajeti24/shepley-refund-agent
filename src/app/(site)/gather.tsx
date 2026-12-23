import { Picture } from "@/components/moss";
import { product } from "@/lib/product";
import { Scene } from "./gather-scene";
import { Section } from "./sections";

const captions = [
  "The sheep are the tickets. Moss gathers them without help.",
  "One stays apart, because the policy does not say where it belongs.",
  "Moss does not guess. It stops, sits down and looks at you.",
];

/**
 * Section 3. In a wide window it is one scene that follows the scroll, with its
 * captions above it. Everywhere else each caption has a still. `whole`, because
 * a section that is skipped cuts off what is wider than the page.
 */
export const Gather = () => (
  <Section
    id="sheepdog"
    title="It works like a sheepdog"
    whole
    lead={`${product.mascot} is the dog in the logo, and ${product.name} does the job the same way.`}
  >
    <Scene>
      <ol className="grid gap-x-10 gap-y-12 text-xl tracking-tight text-balance sm:gap-y-6 sm:text-2xl moves:grid-cols-3">
        {captions.map((caption, i) => (
          <li
            key={caption}
            className="in-step grid items-center gap-x-10 last:font-semibold sm:grid-cols-2 moves:block moves:border-t-2 moves:pt-3 moves:last:font-normal"
          >
            <div className="-mx-4 sm:mask-r-from-98% sm:mx-0 moves:hidden">
              <Picture name={`still-${i + 1}`} width={960} height={480} />
            </div>
            <p>{caption}</p>
          </li>
        ))}
      </ol>
    </Scene>
  </Section>
);
