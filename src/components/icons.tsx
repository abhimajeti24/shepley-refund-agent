// One set, drawn for this product on a 20 by 20 grid with one line width.
const paths = {
  home: "M3 9.2 10 3.5l7 5.7M5 8v8.5h10V8M8.5 16.5V12h3v4.5",
  asks: "M3.5 4.5h13v9H10L6.5 17v-3.5h-3zM8.2 7.9c.2-1 .9-1.5 1.8-1.5 1 0 1.8.6 1.8 1.5 0 1.2-1.8 1.2-1.8 2.3M10 11.7v.1",
  cases: "M3 6h4.5l1.5 2H17v8.5H3zM5 6V3.5h10V8",
  answers: "M5.5 3h9v14L10 13.5 5.5 17zM8 6.5h4M8 9.2h4",
  orders:
    "M3.5 6.5 10 3l6.5 3.5v7L10 17l-6.5-3.5zM3.5 6.5 10 10l6.5-3.5M10 10v7",
  settings:
    "M3 6h7M14 6h3M3 14h3M10 14h7M12 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4M8 12a2 2 0 1 0 0 4 2 2 0 0 0 0-4",
  stop: "M7 3h6l4 4v6l-4 4H7l-4-4V7zM8 8h4v4H8z",
  next: "M4 10h12M11.5 5.5 16 10l-4.5 4.5",
};

/** Beside words that already say it, so it has none of its own. */
export const Icon = ({
  name,
  className = "size-5",
}: {
  name: keyof typeof paths;
  className?: string;
}) => (
  <svg
    viewBox="0 0 20 20"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.6}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={`shrink-0 ${className}`}
  >
    <path d={paths[name]} />
  </svg>
);

/** Moss without the canary: inside the app, that colour means a person is needed. */
export const Mark = () => (
  <svg
    viewBox="0 0 1024 1024"
    aria-hidden="true"
    className="on-fill size-9 shrink-0 rounded-sm bg-line"
  >
    <path
      fill="var(--color-on-fill)"
      d="M0 1024V826C30 780 62 746 95 718C55 676 52 612 108 556C118 504 132 462 158 406C110 280 88 72 176 70C262 70 324 196 358 272C376 270 396 270 420 272L590 318L644 352C700 322 756 314 796 350L880 428C904 452 906 486 890 520C862 584 816 612 773 600L768 690C796 750 792 806 722 866C748 920 760 972 760 1024Z"
    />
    <path
      fill="var(--color-paper)"
      d="M413 270C480 268 540 284 591 315C520 360 482 520 498 590C508 650 540 690 552 750C568 820 610 848 660 850C672 852 670 864 662 876C640 910 636 964 638 1024H240C248 930 224 846 150 766C210 780 270 776 296 740C330 672 430 610 432 400C434 330 430 290 413 270ZM260 586a26 28 0 1 0 52 0a26 28 0 1 0-52 0M584 656a26 28 0 1 0 52 0a26 28 0 1 0-52 0"
    />
    <path
      fill="var(--color-on-fill)"
      d="M384 690C384 654 424 660 456 670C496 682 494 708 468 726C446 742 428 738 408 724C392 712 384 704 384 690Z"
    />
  </svg>
);
