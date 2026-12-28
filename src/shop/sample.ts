import type {
  shopCustomers,
  shopOrderLines,
  shopOrders,
  shopProducts,
  shopShipments,
} from "@/db/schema";

type Row<T extends { $inferInsert: object }> = Omit<
  T["$inferInsert"],
  "workspaceId"
>;
export type SampleShop = {
  // Nothing is missing here that a copied order may lack.
  products: (Row<typeof shopProducts> & { sku: string; priceCents: number })[];
  customers: Row<typeof shopCustomers>[];
  orders: Row<typeof shopOrders>[];
  lines: Row<typeof shopOrderLines>[];
  shipments: (Row<typeof shopShipments> & { dueAt: Date })[];
};

const DAY = 86_400_000;
const FIRST_ORDER = 10001;
const ORDERS = 1200;

// name, price in cents, and "final" for final sale
type Item = [name: string, cents: number, final?: "final"];
const catalogue: Record<string, Item[]> = {
  tents: [
    ["Beck 2 tent", 8400],
    ["Beck 3 tent", 11900],
    ["Scar 1 trekking tent", 21900],
    ["Scar 2 trekking tent", 26900],
    ["Fellside family tent", 34900],
    ["Beck footprint", 2400],
    ["Storm tarp", 5900],
    ["Scar 1 tent, last season", 14900, "final"],
  ],
  packs: [
    ["Gill 18 day pack", 5400],
    ["Gill 26 day pack", 6900],
    ["Hause 45 pack", 12900],
    ["Hause 65 pack", 15900],
    ["Ridge run vest", 7900],
    ["Dry bag set", 2900],
    ["Pack rain cover", 1800],
    ["Hause 45 pack, old colour", 8900, "final"],
  ],
  stoves: [
    ["Ember gas stove", 3900],
    ["Ember twin stove", 8900],
    ["Ember wood burner", 6400],
    ["Titanium pot, 900 ml", 4200],
    ["Nesting pan set", 5200],
    ["Windshield", 1400],
    ["Long spoon", 900],
    ["Ember kettle, dented box", 1900, "final"],
  ],
  clothing: [
    ["Mizzle rain jacket", 14900],
    ["Mizzle rain trousers", 9900],
    ["Herdwick wool base layer", 6900],
    ["Herdwick wool hat", 2400],
    ["Crag fleece", 7900],
    ["Down jacket", 18900],
    ["Trail shirt", 3900],
    ["Worn-once wool socks, sample", 900, "final"],
  ],
  footwear: [
    ["Force approach shoe", 11900],
    ["Force mid boot", 15900],
    ["Cairn mountain boot", 22900],
    ["Trail runner", 10900],
    ["Camp slipper", 3400],
    ["Boot wax", 1100],
    ["Cairn boot, ex-display", 12900, "final"],
    ["Trail runner, discontinued", 5900, "final"],
  ],
};

const firstNames =
  "Priya Tom Amara Jonas Mei Callum Sofia Idris Freya Mateo Aisha Ewan Lena Kofi Hannah Rafael Yuki Nadia Owen Ines Tariq Elsie Bruno Zainab Finn Carmen Arjun Maeve Luca Thandi Oscar Leila Hugo Grace Emeka Anya Rory Salma Nils Ruth".split(
    " ",
  );
const initials = "NBCDGHKMRW".split("");
const carriers = ["Northline", "Parcelway", "Swift Post"];

/** Mulberry32: small, and the same sequence every time. */
function randomFrom(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Tarn & Field, an invented outdoor shop. Pure: the same `now` always gives the
 * same shop. Order 10482 is fixed by hand, because the product demo is about it.
 */
export function buildSampleShop(now: Date): SampleShop {
  const random = randomFrom(10482);
  const int = (min: number, max: number) =>
    min + Math.floor(random() * (max - min + 1));
  const before = (days: number) => new Date(now.getTime() - days * DAY);
  const after = (date: Date, days: number) =>
    new Date(date.getTime() + Math.round(days * DAY));

  const products: SampleShop["products"] = Object.entries(catalogue).flatMap(
    ([category, items]) =>
      items.map(([name, priceCents, final], i) => ({
        id: `prd_${category}_${i + 1}`,
        sku: `TF-${category.slice(0, 2).toUpperCase()}-${String(i + 1).padStart(2, "0")}`,
        name,
        category,
        priceCents,
        finalSale: final === "final",
      })),
  );

  const customers: SampleShop["customers"] = initials.flatMap((initial, i) =>
    firstNames.map((first, j) => ({
      id: `cus_${i * firstNames.length + j + 1}`,
      name: `${first} ${initial}.`,
      email: `${first}.${initial}@example.com`.toLowerCase(),
      createdAt: before(int(90, 900)),
    })),
  );
  const tent = products[0];
  const priya = customers[0];

  const orders: SampleShop["orders"] = [];
  const lines: SampleShop["lines"] = [];
  const shipments: SampleShop["shipments"] = [];

  for (let i = 0; i < ORDERS; i++) {
    const number = FIRST_ORDER + i;
    const id = `ord_${number}`;
    const isTent = number === 10482;
    // Evenly spaced, oldest first, placed so that 10482 falls 34 days back.
    const orderedAt = before((34 * (ORDERS - 0.5 - i)) / (ORDERS - 0.5 - 481));

    const basket = new Map(isTent ? [[tent, 1]] : []);
    const size = isTent ? 1 : int(1, 3);
    while (basket.size < size)
      basket.set(
        products[int(0, products.length - 1)],
        int(1, 5) === 5 ? 2 : 1,
      );
    let totalCents = 0;
    let line = 0;
    for (const [product, quantity] of basket) {
      totalCents += quantity * product.priceCents;
      lines.push({
        id: `lin_${number}_${++line}`,
        orderId: id,
        productId: product.id,
        quantity,
        unitCents: product.priceCents,
      });
    }

    const dueAt = after(orderedAt, isTent ? 10 : int(5, 7));
    const late = random() < 0.04;
    const arrives = isTent
      ? before(15)
      : late
        ? after(dueAt, int(1, 8))
        : after(orderedAt, 1 + random() * 3);
    const deliveredAt = arrives <= now ? arrives : null;
    const shipped = orderedAt <= before(1);
    if (shipped)
      shipments.push({
        id: `shp_${number}`,
        orderId: id,
        carrier: carriers[int(0, carriers.length - 1)],
        dueAt,
        deliveredAt,
      });

    orders.push({
      id,
      number,
      customerId: isTent ? priya.id : customers[int(0, 399)].id,
      status: deliveredAt ? "delivered" : shipped ? "in_transit" : "processing",
      totalCents,
      cardLast4: isTent ? "4242" : String(int(0, 9999)).padStart(4, "0"),
      orderedAt,
    });
  }
  return { products, customers, orders, lines, shipments };
}
