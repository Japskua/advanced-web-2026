/**
 * Why src/config.ts refuses a short JWT_SECRET: a token signed with a weak
 * secret, and how fast someone who holds one token can guess that secret.
 *
 *   bun run test:attack:jwt
 *
 * Everything happens in memory, against a token this script signs itself: no
 * server, no database. The guesses are the words in words.txt, next to this
 * file (the same list `bun run test:attack` uses).
 */
import { SignJWT, decodeJwt, jwtVerify } from "jose";

const encode = (text: string) => new TextEncoder().encode(text);
const words = (await Bun.file(`${import.meta.dir}/words.txt`).text()).split("\n").filter(Boolean);

const ada = { id: crypto.randomUUID(), email: "ada@example.com" };
const bob = { id: crypto.randomUUID(), email: "bob@example.com" };

// The same claims as signToken() in src/middleware/auth-middleware.ts.
async function signToken(user: { id: string; email: string }, secret: string): Promise<string> {
  return await new SignJWT({ email: user.email })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime("2h")
    .sign(encode(secret));
}

/**
 * Guess the secret of an HS256 token. The signature is
 * HMAC-SHA256(header + "." + payload, secret), and both header and payload
 * are in the token, so every guess can be checked without asking the server.
 */
function guessSecret(token: string): { secret: string | null; guesses: number; ms: number } {
  const [header, payload, signature] = token.split(".");
  const signed = `${header}.${payload}`;
  const wanted = Buffer.from(signature!, "base64url").toString("hex");
  const start = performance.now();
  let guesses = 0;
  for (const word of words) {
    guesses++;
    const hmac = new Bun.CryptoHasher("sha256", word).update(signed).digest("hex");
    if (hmac === wanted) return { secret: word, guesses, ms: performance.now() - start };
  }
  return { secret: null, guesses, ms: performance.now() - start };
}

// ---- 1. A token signed with a weak secret --------------------------------------------------------------------------
const WEAK_SECRET = "secret";
console.log(`1. A server signs ada's token with JWT_SECRET="${WEAK_SECRET}"`);
console.log("   (src/config.ts refuses this: shorter than 32 characters)");
const adaToken = await signToken(ada, WEAK_SECRET);
console.log(`   token    ${adaToken.slice(0, 24)}…${adaToken.slice(-12)}`);
// The payload is only Base64URL-encoded: anyone holding the token can read it.
const { email, exp } = decodeJwt(adaToken);
console.log(`   payload  email ${email}, exp ${new Date(exp! * 1000).toISOString().slice(11, 16)} UTC`);

// ---- 2. Guess the secret -------------------------------------------------------------------------------------------
console.log(`\n2. Guess the secret: HMAC-SHA256 with each of ${words.length.toLocaleString("en")} words`);
const weak = guessSecret(adaToken);
if (!weak.secret) {
  console.log(`   not found in ${weak.guesses.toLocaleString("en")} guesses`);
  process.exit(1);
}
console.log(`   found "${weak.secret}" after ${weak.guesses.toLocaleString("en")} guesses, ${weak.ms.toFixed(0)} ms`);

// ---- 3. Sign a token for someone else -------------------------------------------------------------------------------
// With the secret, a token for any user can be made. The server checks it with
// its own key, exactly like requireAuth() does, and accepts it.
console.log("\n3. With the secret, sign a token for bob");
const forged = await signToken(bob, weak.secret);
const { payload } = await jwtVerify(forged, encode(WEAK_SECRET), { algorithms: ["HS256"] });
console.log(`   the server's jwtVerify() accepts it: ${payload.email}`);

// ---- 4. A long random secret ---------------------------------------------------------------------------------------
// What `bun run setup:env` generates: 32 random bytes, 2^256 possible values.
// No word list contains it, and trying them all is out of reach.
const strongSecret = crypto.getRandomValues(new Uint8Array(32)).toBase64();
console.log(`\n4. JWT_SECRET from setup:env: ${strongSecret.slice(0, 12)}… (32 random bytes)`);
const strong = guessSecret(await signToken(ada, strongSecret));
console.log(`   ${strong.secret ? `found "${strong.secret}"` : "not found"} in ${strong.guesses.toLocaleString("en")} guesses, ${strong.ms.toFixed(0)} ms`);
