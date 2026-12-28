import { describe, expect, test } from "vitest";
import { centsOf, misfits, misfitWords, rowsOf } from "@/shopify/order";
import { refundAtShopify as refund } from "../e2e/shopify-stand-in";
import { amount, orderAtShopify } from "./helpers/shopify";

type Order = ReturnType<typeof orderAtShopify>;
type Shop = Parameters<typeof rowsOf>[1];

const usd: Shop = { currency: "USD", taxesIncluded: false };
/** The rows of the order that fits, after this change to it. */
function changed(change: (o: Order) => void, shop: Partial<Shop> = {}) {
  const order = orderAtShopify();
  change(order);
  return rowsOf(order, { ...usd, ...shop });
}
const misfitOf = (change: (o: Order) => void) => changed(change).order.misfit;
const paymentOf = (o: Order) => o.transactions[2];

test("an order that fits, as rows", () => {
  expect(rowsOf(orderAtShopify(), usd)).toEqual({
    order: {
      id: "100700",
      number: 1007,
      status: "delivered",
      totalCents: 14886,
      refundedCents: 0,
      cardLast4: "4242",
      orderedAt: new Date("2026-12-01T10:00:00Z"),
      misfit: null,
    },
    products: [
      {
        id: "501",
        sku: "TENT-1",
        name: "Scar tent - Green",
        category: "Tents",
        priceCents: null,
        finalSale: false,
      },
      {
        id: "502",
        sku: null,
        name: "Wool hat",
        category: "Hats",
        priceCents: null,
        finalSale: true,
      },
    ],
    lines: [
      {
        id: "100701",
        orderId: "100700",
        productId: "501",
        quantity: 1,
        // 100.00 less 10.00, and 7.20 of tax.
        unitCents: 9720,
        todayCents: 10800,
      },
      {
        id: "100702",
        orderId: "100700",
        productId: "502",
        quantity: 2,
        // 48.00 less 4.80, and 3.46 of tax, for two.
        unitCents: 2333,
        // 20.00 x 46.66 / 43.20 is 21.6018.
        todayCents: 2160,
      },
    ],
    shipments: [
      {
        id: "100700",
        orderId: "100700",
        carrier: "UPS",
        dueAt: new Date("2026-12-08T18:00:00Z"),
        deliveredAt: new Date("2026-12-09T15:00:00Z"),
      },
    ],
    refunds: [],
  });
});

describe("money, which comes as text", () => {
  test.each([
    ["0.1", 10],
    ["0.10", 10],
    ["10", 1000],
    ["10.0", 1000],
    ["10.500", 1050],
    ["19.99", 1999],
    // Both are off by one when they are multiplied by 100 as numbers.
    ["1.15", 115],
    ["8.2", 820],
    ["1234567.89", 123456789],
    ["0.0", 0],
  ])("%j is %i cents", (text, cents) => expect(centsOf(text)).toBe(cents));

  test.each([
    "10.005",
    "0.001",
    "-1.00",
    "1,000.00",
    "1e3",
    "",
    ".5",
    "$1",
  ])("%j is no whole number of cents", (text) =>
    expect(centsOf(text)).toBeNaN());

  test("a total or a refund with a fraction of a cent has no row", () => {
    for (const change of [
      (o: Order) => {
        o.totalPriceSet = amount("148.865");
      },
      (o: Order) => {
        o.totalRefundedSet = amount("0.005");
      },
      (o: Order) => {
        o.refunds = [refund(900, "1.005")];
      },
    ])
      expect(() => changed(change)).toThrow(/no whole number of cents/);
  });
});

describe("what was paid for one", () => {
  const paid = (o: Order, shop: Partial<Shop> = {}) =>
    rowsOf(o, { ...usd, ...shop }).lines.map((l) => l.unitCents);

  test("with the tax inside the price, the tax is not added", () => {
    const order = orderAtShopify();
    order.taxesIncluded = true;
    expect(paid(order, { taxesIncluded: true })).toEqual([9000, 2160]);
  });

  test("without a discount and without tax", () => {
    const order = orderAtShopify();
    for (const line of order.lineItems.nodes) {
      line.discountAllocations = [];
      line.taxLines = [];
    }
    expect(paid(order)).toEqual([10000, 2400]);
  });

  test("a discount on a line and its part of one on the order both count", () => {
    const order = orderAtShopify();
    order.lineItems.nodes[0].discountAllocations = [
      { allocatedAmountSet: amount("20.0") },
      { allocatedAmountSet: amount("8.0") },
    ];
    order.lineItems.nodes[1].discountAllocations = [
      { allocatedAmountSet: amount("4.8") },
    ];
    expect(paid(order)).toEqual([7920, 2333]);
  });

  test("three with a tax that leaves a fraction of a cent", () => {
    const { order, lines } = changed((o) => {
      const [line] = o.lineItems.nodes;
      line.quantity = 3;
      line.originalTotalSet = amount("90.0");
      line.discountAllocations = [];
      line.taxLines = [{ priceSet: amount("7.43") }];
    });
    expect(order.misfit).toEqual(["odd_price"]);
    // 32.4766 each. Rows hold whole cents, and never more than was paid.
    expect(lines[0].unitCents).toBe(3247);
  });
});

describe("today's price", () => {
  const today = (
    change: (o: Order) => void,
    shop: Partial<Shop> = {},
  ): (number | null | undefined)[] =>
    changed(change, shop).lines.map((l) => l.todayCents);
  const price = (o: Order, text: string) => {
    o.lineItems.nodes[0].variant = {
      id: "gid://shopify/ProductVariant/501",
      price: text,
    };
  };
  const plain = (o: Order) => {
    o.lineItems.nodes[0].discountAllocations = [];
    o.lineItems.nodes[0].taxLines = [{ priceSet: amount("8.25") }];
  };

  test("lower, equal and higher, with the tax this line had", () => {
    const [first] = changed(plain).lines;
    expect([first.unitCents, first.todayCents]).toEqual([10825, 10825]);
    expect(today((o) => [plain(o), price(o, "80.00")])[0]).toBe(8660);
    expect(today((o) => [plain(o), price(o, "120.00")])[0]).toBe(12990);
  });

  test("with the tax inside both prices, it is the price", () => {
    const inside = (o: Order) => {
      o.taxesIncluded = true;
    };
    expect(today(inside, { taxesIncluded: true })).toEqual([10000, 2000]);
  });

  test("unknown when the store and the order treat tax differently", () => {
    expect(today(() => {}, { taxesIncluded: true })).toEqual([null, null]);
    expect(
      today((o) => {
        o.taxesIncluded = true;
      }),
    ).toEqual([null, null]);
  });

  test("unknown when the variant or the product is gone, or nothing was paid", () => {
    expect(
      today((o) => {
        o.lineItems.nodes[0].variant = null;
        o.lineItems.nodes[1].product = null;
      }),
    ).toEqual([null, null]);
    expect(
      today((o) => {
        o.lineItems.nodes[0].discountAllocations = [
          { allocatedAmountSet: amount("100.0") },
        ];
        o.lineItems.nodes[0].taxLines = [];
      })[0],
    ).toBeNull();
    expect(today((o) => price(o, "99.999"))[0]).toBeNull();
  });
});

const hat = { lineId: "100702", quantity: 1 };
const row = {
  orderId: "100700",
  kind: "refund",
  createdAt: new Date("2026-12-12T09:00:00Z"),
  note: null,
};
test("refunds with lines and without", () => {
  const { order, refunds } = changed((o) => {
    o.displayFinancialStatus = "PARTIALLY_REFUNDED";
    o.totalRefundedSet = amount("28.33");
    o.refunds = [
      refund(900, "23.33", ["SUCCESS"], [hat]),
      // To two cards.
      refund(901, "5.00", ["SUCCESS", "SUCCESS"]),
    ];
  });
  expect(order).toMatchObject({ refundedCents: 2833, misfit: null });
  expect(refunds).toEqual([
    { ...row, id: "900", amountCents: 2333, lines: [hat] },
    { ...row, id: "901", amountCents: 500, lines: [] },
  ]);
});

describe("a refund that gave no money back, or not yet", () => {
  test.each<[string, string, string[]]>([
    ["is pending", "23.33", ["PENDING"]],
    ["failed", "23.33", ["FAILURE"]],
    ["met an error", "23.33", ["ERROR"]],
    ["awaits a response", "23.33", ["AWAITING_RESPONSE"]],
    ["arrived in part", "23.33", ["SUCCESS", "PENDING"]],
    ["has no payment at all", "23.33", []],
    ["took items off for nothing", "0.0", ["SUCCESS"]],
    ["took items off for nothing, without a payment", "0.0", []],
  ])("one that %s has no row, and the order a reason", (_, text, payments) => {
    const { order, refunds } = changed((o) => {
      o.refunds = [refund(900, text, payments, [hat])];
    });
    expect(refunds).toEqual([]);
    expect(order.misfit).toEqual(["refund_open"]);
  });

  test("one that failed and was made again counts once", () => {
    const { order, refunds } = changed((o) => {
      o.displayFinancialStatus = "PARTIALLY_REFUNDED";
      o.totalRefundedSet = amount("23.33");
      o.refunds = [
        refund(900, "23.33", ["FAILURE"], [hat]),
        refund(901, "23.33", ["SUCCESS"], [hat]),
      ];
    });
    expect(refunds).toEqual([
      { ...row, id: "901", amountCents: 2333, lines: [hat] },
    ]);
    expect(order.misfit).toEqual(["refund_open"]);
  });
});

/** Cancels it, and this much of its money goes back. */
const cancelled = (o: Order, text: string) =>
  Object.assign(o, {
    cancelledAt: "2026-12-02T10:00:00Z",
    totalRefundedSet: amount(text),
  });

describe("the parcel and where the order is", () => {
  const parcel = (o: Order) => o.fulfillments[0];
  test.each<[string, string, (o: Order) => void]>([
    ["came", "delivered", () => {}],
    [
      "came, on a day Shopify does not give",
      "delivered",
      (o) => Object.assign(parcel(o), { deliveredAt: null }),
    ],
    [
      "came by its day alone",
      "delivered",
      (o) => Object.assign(parcel(o), { displayStatus: null }),
    ],
    [
      "was picked up",
      "delivered",
      (o) =>
        Object.assign(parcel(o), {
          deliveredAt: null,
          displayStatus: "PICKED_UP",
        }),
    ],
    [
      "is on its way",
      "in_transit",
      (o) =>
        Object.assign(parcel(o), {
          deliveredAt: null,
          displayStatus: "IN_TRANSIT",
        }),
    ],
    [
      "was not sent yet",
      "processing",
      (o) => {
        o.fulfillments = [];
      },
    ],
    [
      "came, and the order was cancelled",
      "cancelled",
      (o) => {
        cancelled(o, "148.86");
      },
    ],
  ])("one that %s is %s", (_, status, change) => {
    expect(changed(change).order).toMatchObject({ status, misfit: null });
  });

  test.each([
    "CANCELLED",
    "ERROR",
    "FAILURE",
  ])("a parcel with the status %s does not count", (status) => {
    const { order, shipments } = changed((o) => {
      parcel(o).status = status;
    });
    expect(shipments).toEqual([]);
    expect(order.status).toBe("processing");
    const beside = changed((o) =>
      o.fulfillments.push({ ...structuredClone(parcel(o)), status }),
    );
    expect(beside.shipments).toHaveLength(1);
    expect(beside.order.misfit).toBeNull();
  });

  test("without a courier or a due date, neither is made up", () => {
    const { shipments } = changed((o) =>
      Object.assign(parcel(o), { trackingInfo: [], estimatedDeliveryAt: null }),
    );
    expect(shipments[0]).toMatchObject({ carrier: null, dueAt: null });
  });
});

describe("what was bought", () => {
  test("a line without a variant gets a product of its own", () => {
    const { lines, products } = changed((o) => {
      Object.assign(o.lineItems.nodes[0], {
        variant: null,
        product: null,
        sku: null,
      });
    });
    expect(lines[0].productId).toBe("line-100701");
    expect(products[0]).toEqual({
      id: "line-100701",
      sku: null,
      name: "Scar tent - Green",
      category: "",
      priceCents: null,
      finalSale: false,
    });
  });

  test("only the tag itself makes a final sale, whatever its capitals", () => {
    const final = (tag: string) =>
      changed((o) => {
        o.lineItems.nodes[0].product = { productType: "", tags: ["a", tag] };
      }).products[0].finalSale;
    expect(["final-sale", "FINAL-SALE", "Final-Sale"].map(final)).toEqual([
      true,
      true,
      true,
    ]);
    expect(["final sale", "not-final-sale", "sale"].map(final)).toEqual([
      false,
      false,
      false,
    ]);
  });

  test("the digits of the card that paid, or none", () => {
    const digits = (
      paymentDetails: Order["transactions"][0]["paymentDetails"],
    ) =>
      changed((o) => {
        paymentOf(o).paymentDetails = paymentDetails;
      }).order.cardLast4;
    expect(digits({ number: "•••• •••• •••• 0007" })).toBe("0007");
    // Another way to pay, and a card that Shopify says nothing of.
    for (const none of [null, {}, { number: null }, { number: "••••" }])
      expect(digits(none)).toBeNull();
  });
});

describe("why an order does not fit", () => {
  const second = <T>(all: T[]) => all.push(structuredClone(all[0]));
  const many = <T>(one: T, n: number) =>
    Array.from({ length: n }, () => structuredClone(one));

  test.each<[(typeof misfits)[number], string, (o: Order) => void]>([
    [
      "unpaid",
      "nothing went through",
      (o) => {
        paymentOf(o).status = "PENDING";
      },
    ],
    [
      "unpaid",
      "Shopify calls it pending",
      (o) => {
        o.displayFinancialStatus = "PENDING";
      },
    ],
    [
      "unpaid",
      "Shopify calls it nothing",
      (o) => {
        o.displayFinancialStatus = null;
      },
    ],
    [
      "unpaid",
      "the payment is less than the total",
      (o) => {
        paymentOf(o).amountSet = amount("148.85");
      },
    ],
    [
      "not_online",
      "marked as paid by hand",
      (o) => {
        paymentOf(o).manualPaymentGateway = true;
      },
    ],
    [
      "not_online",
      "cash",
      (o) => {
        paymentOf(o).gateway = "cash";
      },
    ],
    [
      "not_online",
      "bought in the shop",
      (o) => {
        o.sourceName = "pos";
      },
    ],
    [
      "several_payments",
      "a sale beside the capture",
      (o) => o.transactions.push({ ...paymentOf(o), kind: "SALE" }),
    ],
    [
      "gift_card",
      "paid with one",
      (o) => {
        paymentOf(o).gateway = "gift_card";
      },
    ],
    [
      "gift_card",
      "paid with store credit",
      (o) => {
        paymentOf(o).gateway = "shopify_store_credit";
      },
    ],
    [
      "gift_card",
      "one was bought",
      (o) => {
        o.lineItems.nodes[1].isGiftCard = true;
      },
    ],
    ["several_parcels", "two", (o) => second(o.fulfillments)],
    [
      "part_unsent",
      "one of two hats",
      (o) => {
        o.lineItems.nodes[1].unfulfilledQuantity = 1;
      },
    ],
    [
      "other_currency",
      "the order's",
      (o) => {
        o.currencyCode = "EUR";
      },
    ],
    [
      "other_currency",
      "the customer's",
      (o) => {
        o.presentmentCurrencyCode = "CAD";
      },
    ],
    [
      "odd_price",
      "nothing was paid for the tent",
      (o) => {
        o.lineItems.nodes[0].originalTotalSet = amount("10.0");
        o.lineItems.nodes[0].taxLines = [];
      },
    ],
    [
      "odd_price",
      "an amount that is no whole number of cents",
      (o) => {
        o.lineItems.nodes[0].originalTotalSet = amount("100.005");
      },
    ],
    [
      "edited",
      "",
      (o) => {
        o.edited = true;
      },
    ],
    [
      "duties",
      "now",
      (o) => {
        o.currentTotalDutiesSet = amount("3.0");
      },
    ],
    [
      "duties",
      "when it was placed",
      (o) => {
        o.originalTotalDutiesSet = amount("3.0");
      },
    ],
    [
      "duties",
      "a fee",
      (o) => {
        o.currentTotalAdditionalFeesSet = amount("0.01");
      },
    ],
    [
      "duties",
      "a fee when it was placed, which a return took off",
      (o) => {
        o.currentTotalAdditionalFeesSet = amount("0.0");
        o.originalTotalAdditionalFeesSet = amount("3.0");
      },
    ],
    [
      "duties",
      "on one item",
      (o) => o.lineItems.nodes[0].duties.push({ id: "gid://shopify/Duty/1" }),
    ],
    ...["IN_PROGRESS", "RETURN_REQUESTED", "INSPECTION_COMPLETE"].map(
      (status): ["returning", string, (o: Order) => void] => [
        "returning",
        status,
        (o) => {
          o.returnStatus = status;
        },
      ],
    ),
    [
      "too_long",
      "more lines",
      (o) => {
        o.lineItems.pageInfo.hasNextPage = true;
      },
    ],
    [
      "too_long",
      "10 refunds",
      (o) => {
        o.refunds = many(refund(900, "1.0"), 10);
      },
    ],
    [
      "too_long",
      "50 lines in one refund",
      (o) => {
        o.refunds = [
          refund(900, "1.0"),
          refund(901, "1.0", ["SUCCESS"], many(hat, 50)),
        ];
      },
    ],
    [
      "too_long",
      "5 payments of one refund",
      (o) => {
        o.refunds = [
          refund(900, "1.0"),
          refund(901, "1.0", many("SUCCESS", 5)),
        ];
      },
    ],
    [
      "too_long",
      "10 parcels, of which one counts",
      (o) =>
        o.fulfillments.push(
          ...many({ ...o.fulfillments[0], status: "CANCELLED" }, 9),
        ),
    ],
    [
      "too_long",
      "20 tries to pay",
      (o) => o.transactions.push(...many(o.transactions[0], 17)),
    ],
    [
      "over_refunded",
      "by a cent",
      (o) => {
        o.totalRefundedSet = amount("148.87");
      },
    ],
    [
      "refund_open",
      "one beside others that arrived",
      (o) => {
        o.refunds = [refund(900, "1.0"), refund(901, "1.0", ["PENDING"])];
      },
    ],
    ["cancelled_unrefunded", "no money went back", (o) => cancelled(o, "0.0")],
    [
      "cancelled_unrefunded",
      "all but a cent went back",
      (o) => cancelled(o, "148.85"),
    ],
  ])("%s: %s", (reason, _, change) => {
    expect(misfitOf(change)).toEqual([reason]);
  });

  test("what is just below each limit fits", () => {
    expect(
      misfitOf((o) => {
        o.refunds = [
          ...many(refund(900, "1.0"), 8),
          refund(901, "1.0", many("SUCCESS", 4), many(hat, 49)),
        ];
        o.transactions.push(...many(o.transactions[0], 16));
        o.fulfillments.push(
          ...many({ ...o.fulfillments[0], status: "CANCELLED" }, 8),
        );
        o.returnStatus = "RETURNED";
        o.totalRefundedSet = amount("148.86");
        o.displayFinancialStatus = "REFUNDED";
        o.currentTotalDutiesSet = amount("0.0");
        o.currentTotalAdditionalFeesSet = amount("0.0");
        o.originalTotalAdditionalFeesSet = amount("0.0");
      }),
    ).toBeNull();
  });

  test("a cancelled order fits when all that was paid went back", () => {
    expect(misfitOf((o) => cancelled(o, "148.86"))).toBeNull();
    // Nothing was paid, so nothing has to go back.
    expect(
      misfitOf((o) => {
        cancelled(o, "0.0");
        o.displayFinancialStatus = "VOIDED";
        o.transactions = [];
      }),
    ).toEqual(["unpaid"]);
    // What went back is one of two payments.
    expect(
      misfitOf((o) => {
        cancelled(o, "148.86");
        o.transactions.push(paymentOf(o));
      }),
    ).toEqual(["several_payments", "cancelled_unrefunded"]);
  });

  test("a payment on delivery that is still to come was not made online", () => {
    expect(
      misfitOf((o) => {
        o.displayFinancialStatus = "PENDING";
        o.transactions = [
          {
            ...paymentOf(o),
            kind: "SALE",
            status: "PENDING",
            manualPaymentGateway: true,
          },
        ];
      }),
    ).toEqual(["unpaid", "not_online"]);
    // A refund by hand says nothing of how it was paid.
    expect(
      misfitOf((o) =>
        o.transactions.push({
          ...paymentOf(o),
          kind: "REFUND",
          manualPaymentGateway: true,
        }),
      ),
    ).toBeNull();
  });

  test("an order that cost nothing is unpaid", () => {
    const { order } = changed((o) => {
      o.totalPriceSet = amount("0.0");
      o.transactions = [];
    });
    expect(order).toMatchObject({ totalCents: 0, misfit: ["unpaid"] });
  });

  test("several at once, always in the same order", () => {
    expect(
      misfitOf((o) => {
        o.edited = true;
        o.sourceName = "pos";
        o.totalRefundedSet = amount("200.0");
        second(o.fulfillments);
        o.lineItems.nodes[0].unfulfilledQuantity = 1;
      }),
    ).toEqual([
      "not_online",
      "several_parcels",
      "part_unsent",
      "edited",
      "over_refunded",
    ]);
  });

  test("in words", () => {
    expect(misfits.map((m) => misfitWords[m](1007))).toEqual([
      "Order 1007 isn't paid in full.",
      "Order 1007 wasn't paid online.",
      "Order 1007 was paid in more than one payment.",
      "Order 1007 has a gift card or store credit in it.",
      "Order 1007 went out in more than one parcel.",
      "A part of order 1007 isn't sent yet.",
      "Order 1007 was paid in another currency than the shop's.",
      "An item in order 1007 costs nothing, or its price has a fraction of a cent.",
      "Order 1007 was edited after it was placed.",
      "Order 1007 has duties or import fees.",
      "A return is under way for order 1007.",
      "Order 1007 is too long for me to read in full.",
      "Order 1007 had more refunded than was paid.",
      "Order 1007 has a refund that gave no money back, or not yet.",
      "Order 1007 was cancelled, and not all of the money went back.",
    ]);
  });
});
