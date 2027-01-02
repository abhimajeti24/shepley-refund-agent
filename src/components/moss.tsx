/** A file of public/moss/. Its alt text is empty, because words stand beside it. */
export const Picture = ({
  name,
  width,
  height,
  lazy = true,
}: {
  name: string;
  width: number;
  height: number;
  lazy?: boolean;
}) => (
  // biome-ignore lint/performance/noImgElement: next/image would add its script to the front page.
  <img
    src={`/moss/${name}.webp`}
    alt=""
    width={width}
    height={height}
    loading={lazy ? "lazy" : undefined}
    // What a page opens with is its words.
    fetchPriority={lazy ? undefined : "low"}
    decoding="async"
  />
);

/**
 * Decoration beside words that already say it. Never in a card with money
 * buttons, an error or a log. Asking, done and working stand on the lower edge
 * of their picture, so they can sit on the edge of something.
 */
export const Moss = ({
  pose,
  size,
}: {
  pose: "resting" | "working" | "asking" | "done" | "stuck";
  size: number;
}) => (
  // These two are on the first screen.
  <Picture
    name={pose}
    width={size}
    height={size}
    lazy={pose !== "stuck" && pose !== "asking"}
  />
);
