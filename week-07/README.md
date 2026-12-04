# Week 7 – Authentication and authorization

**Secret Notes** has notes that only logged-in users may read. Users register
with an email and a password, log in, and receive a **JSON Web Token (JWT)**
that proves who they are on later requests. A **WebSocket** shows who else is
online, for logged-in users only. On the client, **React Router** splits the app
into pages and keeps logged-out users away from the protected one.

## Learning objectives

After this week you can:

- store passwords safely with a salted, slow hash (`Bun.password`, Argon2id)
- explain what a JWT contains, why it cannot be forged, and why it can be read
- issue a JWT on login and verify it on protected routes (`401` when missing or invalid)
- authenticate a WebSocket: a one-time ticket over HTTP, checked before the upgrade, and a socket that closes when its token expires
- turn a database constraint violation into a meaningful HTTP status (`409`)
- avoid revealing which emails have accounts
- build a multi-page React app with React Router: routes, links, redirects, protected routes, navigation state
- store a token in the browser, send it with requests, and handle its expiry

## What you build

| Method | Path | Auth | Body | Success | Errors |
| ------ | ---- | ---- | ---- | ------- | ------ |
| `POST` | `/api/auth/register` | – | `{ email, password }` | `201` `PublicUser` | `400` invalid input, `409` email taken |
| `POST` | `/api/auth/login` | – | `{ email, password }` | `200` `{ token, user }` | `401` invalid credentials |
| `GET` | `/api/notes` | Bearer token | – | `200` `Note[]` | `401` not authenticated |
| `POST` | `/api/ws-ticket` | Bearer token | – | `201` `{ ticket }` | `401` not authenticated |
| `GET` | `/ws?ticket=…` | a ticket | – | `101` WebSocket, then `{ type: "online", users }` messages | `401` missing, used or expired ticket |

Client pages: `/login`, `/register`, `/notes` (protected); `/` redirects to `/notes`.

## Running it

```bash
# repository root, once
docker compose up -d

# terminal 1
cd week-07/secret-notes-api
cp .env.example .env          # then put a real random value in JWT_SECRET (see the file)
bun run db:setup              # users and notes tables + three secret notes
bun run dev                   # http://localhost:8000
bun test                      # 18 tests

# terminal 2
cd week-07/secret-notes-client
bun run dev                   # http://localhost:5173
```

## Project structure

```
week-07/
├── shared/
│   ├── types.ts                      Note, PublicUser, Credentials, LoginResponse, WsTicket, ApiResult<T>
│   └── socket-messages.ts            OnlineMessage, CLOSE_TOKEN_EXPIRED
├── secret-notes-api/
│   ├── .env.example                  DATABASE_URL, JWT_SECRET
│   ├── sql/schema.sql                users, notes (+ seed notes)
│   ├── tests/password-attacks.ts     bun run test:attack: a stolen users table, cracked four ways
│   ├── tests/jwt-attack.ts           bun run test:attack:jwt: why JWT_SECRET must be long and random
│   ├── tests/words.txt               the guesses of both: 49,643 dictionary words (public domain)
│   └── src/
│       ├── config.ts                 required env vars; JWT_SECRET ≥ 32 characters
│       ├── router.ts                 register, login, notes, ws-ticket and /ws handlers
│       ├── realtime.ts               WebSocket tickets, who is online, closing at token expiry
│       ├── middleware/
│       │   └── auth-middleware.ts    signToken(), requireAuth(), authenticate()
│       ├── services/
│       │   └── auth-service.ts       register(), login(): hashing and checking passwords
│       ├── repositories/
│       │   ├── user-repository.ts    findUserByEmail(), createUser() (+ unique violation)
│       │   └── notes-repository.ts   listNotes()
│       └── util/                     response.ts (CORS + Authorization), validation.ts
└── secret-notes-client/src/
    ├── main.tsx                      <BrowserRouter>
    ├── App.tsx                       <Routes>
    ├── auth.ts                       token in localStorage
    ├── api.ts                        request<T>() adds "Authorization: Bearer …"; fetchWsTicket()
    ├── hooks/useOnlineUsers.ts       a ticket, then the WebSocket: who is online
    ├── components/                   NavBar, ProtectedRoute
    └── pages/                        LoginPage, RegisterPage, NotesPage
```

---

## Concepts: the back-end

### Authentication vs. authorization

- **Authentication**: *who are you?* Proving identity, here with email and
  password, then with a token.
- **Authorization**: *what may you do?* This week the rule is simple: any
  authenticated user may read the notes. Week 8 adds roles.

The status codes follow the same split: **`401 Unauthorized`** means "not
authenticated" (despite its name), **`403 Forbidden`** means "authenticated, but
not allowed".

### Storing passwords: hashing with `Bun.password`

A password must never be stored as it is, and not encrypted either (anything
encrypted can be decrypted by whoever holds the key). It is stored as a
**hash**, the output of a one-way function:

```ts
const passwordHash = await Bun.password.hash(password);
// "$argon2id$v=19$m=65536,t=2,p=1$k3Jp…$Wq8u…"

const valid = await Bun.password.verify(password, user.passwordHash);
```

A password hash has to be:

- **salted**: a random value is mixed in for every password, so equal
  passwords get different hashes, and precomputed "rainbow tables" are useless.
- **slow**: Argon2id deliberately uses time and memory, so an attacker who
  steals the table can try only a handful of guesses per second per CPU core,
  not billions. Fast hashes such as SHA-256 are the wrong tool here.

See it for yourself: `bun run test:attack` in `secret-notes-api` stores
"correct horse" for two users in four ways and attacks each one the way a
thief with the stolen table would (`tests/password-attacks.ts`). Plain text
and encryption fall at once, because the key sits on the same server. SHA-256
falls to a dictionary attack in about a minute on one CPU core, both users at
once because equal passwords give equal hashes. Argon2id manages about 14
guesses a second, so the same search would take more than a year, and again
for every user. A slow hash only slows guessing, though: `123456` is the first
guess on every list.

`Bun.password` uses **Argon2id** by default (the current OWASP recommendation)
and supports bcrypt (`{ algorithm: "bcrypt" }`). The algorithm, its settings
and the salt are stored in the hash string itself, so `verify` needs nothing
else. It is built into Bun, so there is no library to install.

### Registering safely

```ts
if (await findUserByEmail(email)) throw new EmailTakenError();   // friendly check
...
await createUser(user);                                           // may still fail…
```

Two registrations with the same email arriving at the same moment can both pass
the first check. The `unique` constraint on `users.email` guarantees only one
row is inserted. The repository recognises PostgreSQL's error code for a
unique violation and converts it:

```ts
if (error instanceof SQL.PostgresError && error.errno === "23505") {
  throw new EmailTakenError();   // the router turns this into 409 Conflict
}
```

`errno` holds PostgreSQL's five-character SQLSTATE code. (Last year's code
compared the error *message* with `"23505"`, so this case was never detected.)

Emails are also **normalised** (trimmed, lower-cased) before storing and
comparing, so `Ada@Example.com` and `ada@example.com` are one account.

### Logging in without leaking information

```ts
if (!user) throw new InvalidCredentialsError();
if (!(await Bun.password.verify(password, user.passwordHash))) throw new InvalidCredentialsError();
```

Both failures produce the same `401` and the same message. Different messages
("no such user" vs. "wrong password") would let anyone find out which email
addresses are registered. Week 11 demonstrates exactly that attack.

### JSON Web Tokens

After a successful login the API returns a token:

```
eyJhbGciOiJIUzI1NiJ9.eyJlbWFpbCI6ImFkYUBleGFtcGxlLmNvbSIsInN1YiI6IjNmMWMi…fQ.k8Pz2rQ…
└──── header ──────┘ └──────────────────── payload ───────────────────────┘ └ signature ┘
```

| Part | Content |
| ---- | ------- |
| header | `{"alg":"HS256"}` – the signing algorithm |
| payload | `{"email":"ada@example.com","sub":"<user id>","iat":…,"exp":…}` – the *claims* |
| signature | HMAC-SHA256 of header and payload, keyed with `JWT_SECRET` |

- The header and payload are only Base64URL-**encoded**. Anyone can read them
  (paste a token into <https://jwt.io>). Never put secrets in a token.
- Nobody can **change** them without the secret: the signature would no longer
  match. The tests prove that a token with an edited payload, a token signed
  with a different secret, and an expired token are all rejected.
- The server stores nothing about issued tokens; verifying the signature and
  `exp` is enough. That is *stateless* authentication. The flip side: a token
  cannot be revoked before it expires, so keep lifetimes short (here 2 hours).

Bun has no JWT functions built in. With Web Crypto (`crypto.subtle`) we could
compute the HMAC ourselves, but a JWT library has to get many details right:
Base64URL without padding, a constant-time signature comparison, checking
`exp` (and `nbf`, `iat`) with some clock tolerance, refusing `"alg": "none"`
and algorithms we did not choose, and telling every kind of broken token apart
from a valid one. Mistakes in these have caused real security bugs in JWT
libraries (`"alg": "none"` most famously). So we use
[`jose`](https://github.com/panva/jose), named after the IETF's *JSON Object
Signing and Encryption* standards (JWS, JWE, JWK, JWA and JWT, RFCs 7515–7519).
It is maintained by Filip Skokan, has no dependencies (`bun add jose` installs
exactly one package), is MIT-licensed, and runs on Web Crypto, so the same code
works in Bun, Node.js, Deno, browsers and Cloudflare Workers. We use two of its
functions:

```ts
await new SignJWT({ email: user.email })
  .setProtectedHeader({ alg: "HS256" })
  .setSubject(user.id)
  .setIssuedAt()
  .setExpirationTime("2h")
  .sign(secretKey);

const { payload } = await jwtVerify(token, secretKey, { algorithms: ["HS256"] });
```

The client sends the token in the standard header:

```
Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.…
```

and `requireAuth(req)` returns the user or `null`:

```ts
async function listNotesHandler(req: Request): Promise<Response> {
  const user = await requireAuth(req);
  if (!user) return fail("Not authenticated", 401);
  return ok(await listNotes());
}
```

Every protected handler must remember to make this call. Week 8 replaces it
with an Elysia macro, `{ auth: true }` on the route, so the check is part of
the route definition and cannot be forgotten.

### Secrets in configuration

`JWT_SECRET` must be long and random; whoever knows it can mint tokens for any
user. `config.ts` refuses to start if it is missing or shorter than 32
characters. Generate one with:

```bash
bun -e 'console.log(crypto.getRandomValues(new Uint8Array(32)).toBase64())'
```

Why the check matters: `bun run test:attack:jwt` in `secret-notes-api` signs
a token with `JWT_SECRET=secret` (`tests/jwt-attack.ts`). Header and payload
are inside the token, so each guess at the secret can be checked offline,
without asking the server: the word list finds `secret` in milliseconds, and
with it the script signs a token for bob that `jwtVerify()` accepts. The same
guesses against a random 32-byte secret find nothing.

CORS now also allows the `Authorization` header (`util/response.ts`), since
the client sends it cross-origin.

### WebSockets with a login

Since week 5 the apps push live updates over a WebSocket. This week's socket
tells every logged-in user who else has the notes page open, so it must know
who is on the other end, and refuse everyone else.

The catch: a WebSocket starts as an HTTP request (`GET /ws` with
`Upgrade: websocket`), but the browser's `new WebSocket(url)` cannot add
headers to it. The `Authorization: Bearer …` header that `fetch` sends is not
possible. The usual ways out:

| Way | Problem |
| --- | ------- |
| The JWT in the URL: `ws://…/ws?token=eyJ…` | URLs end up in server and proxy logs, and that token is valid for two hours |
| The JWT as the first message | The socket is already open before the server knows who is on it |
| **A ticket** (what we do) | One extra request; the server keeps the tickets for 30 seconds |

1. The client asks for a ticket with its token, over normal HTTP:
   `POST /api/ws-ticket` with `Authorization: Bearer …` answers
   `201 {"ok":true,"data":{"ticket":"fab22c82-…"}}`. The ticket is a random id
   that works **once** and only for **30 seconds**, so it is harmless if it
   ends up in a log.
2. The client opens `ws://localhost:8000/ws?ticket=fab22c82-…`. The route
   handler redeems the ticket **before** `server.upgrade()`. Without a valid
   ticket the answer is a plain `401`, and no socket is ever opened.
3. `server.upgrade(req, { data: auth })` stores the user with the socket, so
   every WebSocket handler knows who it is talking to (`ws.data.user`).

```ts
function socketHandler(req: Request, server: Server<SocketData>): Response | undefined {
  const auth = redeemTicket(new URL(req.url).searchParams.get("ticket"));
  if (!auth) return fail("Not authenticated", 401);

  if (server.upgrade(req, { data: auth })) return undefined;
  return fail("Expected a WebSocket upgrade request.", 426);
}
```

One more thing differs from HTTP: a request is checked once and is over in
milliseconds, but a socket stays open for hours, longer than the token that
opened it. So the socket closes itself when the token expires, with the close
code `4401` (codes 4000–4999 are free for applications). The client then sends
the user to the login page, just as after a `401`:

```ts
const msLeft = ws.data.expiresAt * 1000 - Date.now();
ws.data.expiryTimer = setTimeout(() => ws.close(CLOSE_TOKEN_EXPIRED, "Token expired"), msLeft);
```

`authenticate(req)` in `auth-middleware.ts` returns the user and `expiresAt`,
the token's `exp`; `requireAuth(req)` returns just the user, as before.

The tickets live in memory: the one small piece of state in an otherwise
stateless API. With several API instances, each would know only its own
tickets (week 11 comes back to shared state).

## Concepts: the front-end

### React Router

A single-page application still has "pages": different URLs that show
different screens. React Router maps URLs to components and changes the URL
without reloading the page:

```tsx
// main.tsx
<BrowserRouter>
  <App />
</BrowserRouter>

// App.tsx
<Routes>
  <Route path="/" element={<Navigate to="/notes" replace />} />
  <Route path="/login" element={<LoginPage />} />
  <Route path="/register" element={<RegisterPage />} />
  <Route path="/notes" element={<ProtectedRoute><NotesPage /></ProtectedRoute>} />
  <Route path="*" element={<div className="card">Page not found.</div>} />
</Routes>
```

| Tool | Use |
| ---- | --- |
| `<Link to="/register">` | A link that navigates without a reload (a plain `<a href>` reloads the whole app) |
| `<Navigate to="…" replace />` | Redirect while rendering |
| `useNavigate()` | Navigate from code, e.g. after a successful login |
| `useLocation()` | The current URL and its navigation `state` |

Install it with `bun add react-router`. (Since version 7 the package is
`react-router`; `react-router-dom` is an older alias.)

Deep links such as <http://localhost:5173/notes> work in development because
Bun's dev server answers unknown paths with `index.html`; the router then
picks the page. Week 12 configures the same behaviour for the production host.

### Protected routes

```tsx
export default function ProtectedRoute({ children }) {
  const location = useLocation();
  if (!isLoggedIn()) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  return children;
}
```

The original location travels in the **navigation state**, so after logging
in, `LoginPage` sends the user back to where they wanted to go. The register
page uses the same mechanism to pass a success message to the login page.

A protected route is a **convenience**, not a security measure: anyone can
change JavaScript running in their own browser. The data is protected because
the API answers `401` without a valid token.

### Keeping the token

`auth.ts` stores the token in `localStorage`, so the user stays logged in
across reloads. `api.ts` adds it to every request:

```ts
const token = getToken();
if (token) headers.set("Authorization", `Bearer ${token}`);
```

When the API answers `401` (the token expired, or was tampered with),
`NotesPage` clears the token and redirects to the login page with a message.

### Who is online

`hooks/useOnlineUsers.ts` follows week 6's `useGallerySocket`: it fetches a
ticket with `fetchWsTicket()` (the request helper adds the token), opens
``new WebSocket(`${WS_URL}?ticket=${ticket}`)``, keeps the latest
`{ type: "online", users }` message in state, and closes the socket in the
effect's cleanup. When the socket closes with `CLOSE_TOKEN_EXPIRED`, `NotesPage`
clears the token and sends the user to log in again. `NotesPage` shows the list
as "Online now: ada@example.com, bob@example.com".

`localStorage` is readable by any script on the page, so an XSS vulnerability
would expose the token. Week 10 shows the alternative: an `HttpOnly` session
cookie that JavaScript cannot read.

### Re-rendering the navigation bar

The login state lives in `localStorage`, which React does not observe. `NavBar`
calls `useLocation()`, which makes it re-render on every navigation, so the
links switch from *Login/Register* to *Logout* right after logging in.
Week 8 replaces the trick with `useSyncExternalStore`, and week 12 with an
authentication **context**.

## Lecture walkthrough

**Back-end**

1. `sql/schema.sql`, `bun run db:setup`. Look at the `unique` constraint.
2. `.env` with `JWT_SECRET`, `config.ts`.
3. `user-repository.ts` with the unique-violation handling, `notes-repository.ts`.
4. `auth-service.ts`: `register` with `Bun.password.hash`; `login` with
   `verify`. Look at a hash in the database.
5. `auth-middleware.ts`: `signToken`, `requireAuth`, `authenticate`. Decode a token on jwt.io.
6. `router.ts` and test with curl:

   ```bash
   curl -X POST http://localhost:8000/api/auth/register -H "content-type: application/json" \
     -d '{"email":"ada@example.com","password":"correct horse"}'

   TOKEN=$(curl -s -X POST http://localhost:8000/api/auth/login -H "content-type: application/json" \
     -d '{"email":"ada@example.com","password":"correct horse"}' | bun -e 'console.log(JSON.parse(await Bun.stdin.text()).data.token)')

   curl -i http://localhost:8000/api/notes                                   # 401
   curl http://localhost:8000/api/notes -H "Authorization: Bearer $TOKEN"    # 200
   ```

7. `realtime.ts` and the two new routes, then the WebSocket's front door by hand:

   ```bash
   curl -i -X POST http://localhost:8000/api/ws-ticket                                 # 401
   curl -X POST http://localhost:8000/api/ws-ticket -H "Authorization: Bearer $TOKEN"  # 201 { ticket }
   curl -i http://localhost:8000/ws                                                    # 401: no socket
   ```

**Front-end**

8. `bun add react-router`; `BrowserRouter` in `main.tsx`, `Routes` in `App.tsx`.
9. `auth.ts` and `api.ts` (token header, `ApiError` with status).
10. `RegisterPage`, `LoginPage` (navigation state), `NotesPage` (401 handling).
11. `ProtectedRoute`, `NavBar`, `useOnlineUsers`.
12. Demonstrate: open `/notes` logged out; log in; log in as another user in a
    private window and watch "Online now" change in both; edit the token in
    DevTools → Application → Local Storage and reload.

## Compared with last year's Deno version

| Deno | Bun |
| ---- | --- |
| `jsr:@felix/bcrypt` | `Bun.password` (built in, Argon2id by default) |
| `--allow-net --allow-env --allow-read --allow-write --allow-ffi --env-file=.env` | nothing: `.env` is loaded automatically |
| `react-router-dom` | `react-router` |

Fixed: registration validates its input (it crashed with `500` on a missing
field), the unique-violation check uses the real error code, a missing
`JWT_SECRET` stops the server, login returns the token inside the usual
`data` envelope, and unknown routes return JSON.

## Exercises

1. Add `GET /api/auth/me` that returns the `PublicUser` for the token. Use it
   in the client to show "Logged in as …" in the navigation bar.
2. Give each note an owner (`user_id`) and let users create their own notes
   (`POST /api/notes`). `GET /api/notes` should return only the caller's notes.
   Which SQL changes, and where does the user id come from? (Never from the
   request body.)
3. Log the user out automatically when the token expires: decode `exp` from the
   payload (`JSON.parse(atob(token.split(".")[1]))`) and set a timer.
4. The token is valid for 2 hours. What could you do if a user's account is
   deleted after they logged in? List options and their costs.

## Further reading

- [Bun: Hashing passwords](https://bun.sh/docs/runtime/hashing)
- [OWASP: Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- [jwt.io: Introduction to JSON Web Tokens](https://jwt.io/introduction)
- [jose documentation](https://github.com/panva/jose)
- [React Router: Declarative mode](https://reactrouter.com/start/declarative/installation)
- [MDN: HTTP authentication](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Authentication)
