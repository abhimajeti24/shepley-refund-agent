// Makes one captured Razorpay test-mode payment and prints its id.
// Usage: node scripts/razorpay-test-payment.mjs [amountPaise=50000]
// Server-to-server payments are off in test mode, so this serves Checkout on
// localhost and drives it headless: Netbanking, the mock bank, Success.
// Reads RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET from .env.local; prints neither.
import crypto from "node:crypto";
import http from "node:http";
import { chromium } from "@playwright/test";

process.loadEnvFile(".env.local");
const { RAZORPAY_KEY_ID: keyId, RAZORPAY_KEY_SECRET: keySecret } = process.env;
if (!keyId || !keySecret) throw new Error("RAZORPAY_KEY_ID/SECRET are not set");
if (!keyId.startsWith("rzp_test_"))
  throw new Error("RAZORPAY_KEY_ID is not a test key");
const amount = Number(process.argv[2] ?? 50000);
const auth = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`;

const orderRes = await fetch("https://api.razorpay.com/v1/orders", {
  method: "POST",
  headers: { authorization: auth, "content-type": "application/json" },
  body: JSON.stringify({
    amount,
    currency: "INR",
    receipt: `seed-${Date.now()}`,
  }),
});
if (!orderRes.ok) throw new Error(`order failed: ${orderRes.status}`);
const order = await orderRes.json();

let paid;
const page = `<!doctype html><meta charset="utf-8"><title>test payment</title>
<script src="https://checkout.razorpay.com/v1/checkout.js"></script>
<button id="pay">Pay</button><pre id="out"></pre>
<script>
const rzp = new Razorpay({
  key: ${JSON.stringify(keyId)}, order_id: ${JSON.stringify(order.id)},
  amount: ${order.amount}, currency: "INR", name: "Shepley test payment",
  prefill: { email: "test@example.com", contact: "9999999999" },
  handler: async (res) => {
    await fetch("/done", { method: "POST", body: JSON.stringify(res) });
    document.getElementById("out").textContent = "done";
  },
});
document.getElementById("pay").onclick = () => rzp.open();
</script>`;

const server = http.createServer(async (req, res) => {
  if (req.method === "POST" && req.url === "/done") {
    let body = "";
    for await (const c of req) body += c;
    const r = JSON.parse(body);
    const expected = crypto
      .createHmac("sha256", keySecret)
      .update(`${r.razorpay_order_id}|${r.razorpay_payment_id}`)
      .digest("hex");
    if (expected === r.razorpay_signature) paid = r.razorpay_payment_id;
    res.writeHead(200).end("ok");
  } else res.writeHead(200, { "content-type": "text/html" }).end(page);
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext();
  const tab = await ctx.newPage();
  await tab.goto(`http://localhost:${server.address().port}/`);
  await tab.click("#pay");
  const f = tab.locator("iframe").contentFrame();
  const phone = f.getByTestId("contactNumber");
  // The contact modal appears late, and only sometimes.
  if (
    await phone.waitFor({ timeout: 15000 }).then(
      () => true,
      () => false,
    )
  ) {
    // ponytail: fill() is rejected by Checkout's validator; real keystrokes pass
    await phone.click();
    await phone.press("Control+a");
    await phone.press("Backspace");
    await phone.pressSequentially("9123456780", { delay: 40 });
    await f.getByRole("button", { name: "Continue" }).click();
  }
  await f
    .getByRole("button", { name: "Netbanking" })
    .first()
    .click({ timeout: 10000 });
  const popup = ctx.waitForEvent("page");
  await f
    .getByTestId("netbanking-list-suggested")
    .getByText("Bank of Baroda - Retail")
    .click();
  await (await popup).getByText("Success", { exact: true }).click();
  await tab.waitForFunction(
    () => document.getElementById("out").textContent,
    null,
    { timeout: 30000 },
  );
} finally {
  await browser.close();
  server.close();
}
if (!paid) throw new Error("Checkout finished without a verified payment");
console.log(paid);
