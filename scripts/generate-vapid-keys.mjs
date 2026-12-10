import crypto from "node:crypto";

const curve = crypto.createECDH("prime256v1");
curve.generateKeys();

const publicKey = curve.getPublicKey();
const privateKey = curve.getPrivateKey();

function base64url(buf) {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

console.log("");
console.log("VAPID keys generated! Add these to your environment:");
console.log("");
console.log("  VAPID_PUBLIC_KEY=" + base64url(publicKey));
console.log("  VAPID_PRIVATE_KEY=" + base64url(privateKey));
console.log("  VAPID_EMAIL=mailto:admin@yourdomain.com");
console.log("");
console.log("For Cloudflare Pages:");
console.log("  cf workers secrets update VAPID_PRIVATE_KEY --worker cf-ap");
console.log("  cf workers secrets update VAPID_EMAIL --worker cf-ap");
console.log("  # VAPID_PUBLIC_KEY is a plain var: .env / cloudflare.config.ts");
console.log("");