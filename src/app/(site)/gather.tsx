import { Picture } from "@/components/moss";
import { product } from "@/lib/product";
import { Scene } from "./gather-scene";
import { Head } from "./sections";

const captions = [
  "The sheep are the tickets. Moss gathers them without help.",
  "One stays apart, because the policy does not say where it belongs.",
  "Moss does not guess. It stops, sits down and looks at you.",
];

/**
 * In a wide window it is one scene that follows the scroll and fills the
 * window, with its words above it. Everywhere else each caption has a still.
 */
export const Gather = () => (
  <section
    aria-labelledby="sheepdog"
    className="wide overflow-clip bg-rail py-20 moves:py-0"
  >
    <Scene>
      <div>
        <Head
          id="sheepdog"
          title="It works like a sheepdog"
          lead={`${product.mascot} is the dog in the logo, and ${product.name} does the job the same way.`}
        />
      </div>
      <ol className="mt-10 grid gap-x-10 gap-y-12 text-xl tracking-tight text-balance sm:gap-y-6 sm:text-2xl moves:mt-0 moves:grid-cols-3">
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
  </section>
);
