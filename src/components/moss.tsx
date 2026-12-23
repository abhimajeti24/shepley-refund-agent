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
    decoding="async"
  />
);

/** Decoration beside words that already say it. Never beside money, an error or a log. */
export const Moss = ({
  pose,
  size,
}: {
  pose: "resting" | "working" | "asking" | "done" | "stuck";
  size: number;
}) => (
  // Where no page is, there is nothing else to load first.
  <Picture name={pose} width={size} height={size} lazy={pose !== "stuck"} />
);
