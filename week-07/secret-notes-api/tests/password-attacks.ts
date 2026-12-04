/**
 * Why passwords are stored as salted, slow hashes: four ways to store one
 * password, and how a thief who steals the users table gets it back.
 *
 *   bun run test:attack
 *
 * ada and bob both chose "correct horse". Everything happens in memory: no
 * database, nothing written to disk. It is not part of `bun test` (the file
 * name does not end in .test.ts) because the SHA-256 search takes about a
 * minute on purpose.
 *
 * The guesses are every pair of words from words.txt, next to this file:
 * the 49,643 lowercase words of 3 to 7 letters from Webster's Second
 * International dictionary (1934, public domain), the list macOS ships as
 * /usr/share/dict/words.
 */

const PASSWORD = "correct horse";
const EMAILS = ["ada@example.com", "bob@example.com"];

// ---- 1. Plain text -------------------------------------------------------------------------------------------------
console.log(`A stolen users table: ada and bob both chose "${PASSWORD}"\n`);
console.log("1. Plain text: nothing to crack");
for (const email of EMAILS) console.log(`   ${email} | ${PASSWORD}`);

// ---- 2. Encrypted -------------------------------------------------------------------------------------------------
// The server needs the key to decrypt, so the key lives on the same server
// (in a real app: PASSWORD_KEY in .env), and whoever steals the table usually
// gets the key as well.
console.log("\n2. Encrypted (AES-256-GCM): the key is on the same server");
const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);

// Uint8Array<ArrayBuffer>: bytes in a plain ArrayBuffer, the kind crypto.subtle accepts.
async function encrypt(password: string): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(12)); // new for every value, so equal passwords look different
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(password));
  return new Uint8Array([...iv, ...new Uint8Array(ciphertext)]);
}

async function decrypt(stored: Uint8Array<ArrayBuffer>): Promise<string> {
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: stored.subarray(0, 12) }, key, stored.subarray(12));
  return new TextDecoder().decode(plain);
}

for (const email of EMAILS) {
  const stored = await encrypt(PASSWORD);
  const shown = Buffer.from(stored).toString("base64").slice(0, 16);
  console.log(`   ${email} | ${shown}…  decrypted: ${await decrypt(stored)}`);
}

// ---- 3. Fast hash -------------------------------------------------------------------------------------------------
// A hash cannot be turned back into the password, but it can be guessed: hash
// a guess, compare it with the stolen hashes, repeat. SHA-256 is built to be
// fast, so the guessing is fast too.
const words = (await Bun.file(`${import.meta.dir}/words.txt`).text()).split("\n").filter(Boolean);

const sha256Hex = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");
const stolenSha = EMAILS.map((email) => ({ email, hash: sha256Hex(PASSWORD) }));

console.log(`\n3. Fast hash (SHA-256): every pair of ${words.length.toLocaleString("en")} words`);
for (const { email, hash } of stolenSha) console.log(`   ${email} | ${hash.slice(0, 16)}…  the same hash`);

// Speed matters here, so the loop reuses one output buffer and compares the
// first 4 bytes as a number before it looks at the whole hash.
const wanted = new Map<number, string>(); // first 4 bytes → the whole hash
for (const { hash } of stolenSha) wanted.set(Number.parseInt(hash.slice(0, 8), 16), hash);
const out = new Uint8Array(32);
const first4 = new DataView(out.buffer);

let guesses = 0;
let foundAt = 0;
const start = performance.now();
search: for (const a of words) {
  for (const b of words) {
    const guess = `${a} ${b}`;
    Bun.SHA256.hash(guess, out);
    guesses++;
    const hash = wanted.get(first4.getUint32(0));
    if (hash === undefined || Buffer.from(out).toString("hex") !== hash) continue;

    const seconds = (performance.now() - start) / 1000;
    foundAt = guesses;
    console.log(`   found after ${guesses.toLocaleString("en")} guesses, ${seconds.toFixed(1)} s, ` +
      `${(guesses / seconds / 1e6).toFixed(1)} million a second`);
    // Equal passwords have equal hashes: one hit cracks every user who shares it.
    for (const user of stolenSha.filter((u) => u.hash === hash)) console.log(`   ${user.email}  ${guess}`);
    wanted.delete(first4.getUint32(0));
    if (wanted.size === 0) break search;
  }
}
if (foundAt === 0) {
  console.log(`   not found in ${guesses.toLocaleString("en")} guesses`);
  process.exit(1);
}

// ---- 4. Salted, slow hash -----------------------------------------------------------------------------------------
// The same guesses in the same order against Argon2id, what the app uses. Every
// hash has its own salt, so one guess checks one user only, and every guess
// costs about 70 ms. Ten seconds are enough to see the rate.
const stolenArgon = await Promise.all(EMAILS.map(async (email) => ({ email, hash: await Bun.password.hash(PASSWORD) })));
const ada = stolenArgon[0]!;

console.log("\n4. Salted, slow hash (Argon2id): the same guesses for 10 s");
for (const { email, hash } of stolenArgon) console.log(`   ${email} | ${hash.slice(0, 46)}…  another salt`);

let slowGuesses = 0;
const slowStart = performance.now();
slow: for (const a of words) {
  for (const b of words) {
    if (Bun.password.verifySync(`${a} ${b}`, ada.hash)) break slow;
    slowGuesses++;
    if (performance.now() - slowStart > 10_000) break slow;
  }
}
const slowSeconds = (performance.now() - slowStart) / 1000;
const rate = slowGuesses / slowSeconds;
console.log(`   ${ada.email}: ${slowGuesses} guesses in ${slowSeconds.toFixed(1)} s, ${rate.toFixed(1)} a second`);
console.log(`   ${foundAt.toLocaleString("en")} guesses at this rate: ≈ ${Math.round(foundAt / rate / 86400)} days per user`);
