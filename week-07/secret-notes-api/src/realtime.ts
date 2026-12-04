/**
 * Who is online, over a WebSocket: for logged-in users only.
 *
 * A WebSocket starts as an HTTP request (GET /ws with "Upgrade: websocket"),
 * as in weeks 5 and 6. The browser's `new WebSocket(url)` has no way to add
 * headers, so the JWT cannot travel in an Authorization header as it does with
 * fetch. The usual ways out:
 *
 *   - The JWT in the URL (ws://…/ws?token=eyJ…). Simple, but URLs end up in
 *     server and proxy logs, and that token is valid for two hours.
 *   - The JWT as the first message. Then the socket is already open before the
 *     server knows who is on the other end.
 *   - A ticket (what we do). The client asks for one with its JWT over normal
 *     HTTP (POST /api/ws-ticket), then opens ws://…/ws?ticket=…. A ticket is a
 *     random id that works once and only for 30 seconds, so it is harmless if
 *     it ends up in a log.
 *
 * The ticket is checked BEFORE the upgrade (router.ts, socketHandler): without
 * a valid one the client gets a plain 401 and never a socket.
 *
 * The tickets live in memory, in this process: the one small piece of state in
 * an otherwise stateless API. With several API instances, each would only know
 * its own tickets (week 11 comes back to state shared between instances).
 */
import type { WebSocketHandler } from "bun";
import type { PublicUser } from "@shared/types";
import { CLOSE_TOKEN_EXPIRED, type ServerMessage } from "@shared/socket-messages";
import type { Authenticated } from "./middleware/auth-middleware";

const TICKET_LIFETIME_MS = 30_000;

type Ticket = Authenticated & { validUntil: number };
const tickets = new Map<string, Ticket>();

// A new one-time ticket for a user whose token was just verified.
export function issueTicket(auth: Authenticated): string {
  const now = Date.now();
  // Forget tickets that were never used, so the map cannot grow forever.
  for (const [id, ticket] of tickets) {
    if (ticket.validUntil < now) tickets.delete(id);
  }

  const id = crypto.randomUUID();
  tickets.set(id, { ...auth, validUntil: now + TICKET_LIFETIME_MS });
  return id;
}

// The user a ticket was issued for, or null. A ticket works only once.
export function redeemTicket(id: string | null): Authenticated | null {
  if (!id) return null;
  const ticket = tickets.get(id);
  tickets.delete(id);
  if (!ticket || ticket.validUntil < Date.now()) return null;
  return { user: ticket.user, expiresAt: ticket.expiresAt };
}

// What Bun keeps with every open socket: server.upgrade(req, { data }) in
// router.ts puts it there, and every handler below reads it as ws.data.
export type SocketData = Authenticated & { expiryTimer?: Timer };

// Every open notes page subscribes to this topic.
export const ONLINE_TOPIC = "online";

// Open sockets per user (one user may have several tabs open).
const openSockets = new Map<string, { user: PublicUser; count: number }>();

function onlineMessage(): string {
  const users = [...openSockets.values()].map((entry) => entry.user.email).sort();
  const message: ServerMessage = { type: "online", users };
  return JSON.stringify(message);
}

export const websocket: WebSocketHandler<SocketData> = {
  open(ws) {
    const { user } = ws.data;
    const entry = openSockets.get(user.id) ?? { user, count: 0 };
    entry.count++;
    openSockets.set(user.id, entry);

    ws.subscribe(ONLINE_TOPIC);
    const message = onlineMessage();
    ws.send(message); // to the new tab itself
    ws.publish(ONLINE_TOPIC, message); // to every OTHER subscriber

    // The socket was opened with a token that expires (exp, in seconds). A
    // socket can stay open for hours, so it closes itself when the token runs
    // out, with our own close code: the client then sends the user to log in.
    const msLeft = ws.data.expiresAt * 1000 - Date.now();
    ws.data.expiryTimer = setTimeout(() => ws.close(CLOSE_TOKEN_EXPIRED, "Token expired"), msLeft);
  },

  // The clients do not send anything. Bun requires the handler anyway.
  message() {},

  close(ws) {
    clearTimeout(ws.data.expiryTimer);
    const entry = openSockets.get(ws.data.user.id);
    if (entry && --entry.count === 0) openSockets.delete(ws.data.user.id);
    // Bun has already unsubscribed the closed socket; the others hear about it.
    ws.publish(ONLINE_TOPIC, onlineMessage());
  },
};
