// Makes a username and a password for the payment company's reviewers, and the
// setting that lets them in. It stores nothing: what it prints is the only copy.
// Usage: node scripts/review-login.mjs
import { createHash, randomBytes } from "node:crypto";

const username = "shepley-review";
const password = randomBytes(18).toString("base64url");
const hash = createHash("sha256")
  .update(`${username}:${password}`)
  .digest("hex");

console.log(`Username: ${username}
Password: ${password}
REVIEW_LOGIN=${hash}

Type the username and the password into Razorpay's form.
Put the REVIEW_LOGIN line into the site's settings at Vercel, and deploy again.`);
