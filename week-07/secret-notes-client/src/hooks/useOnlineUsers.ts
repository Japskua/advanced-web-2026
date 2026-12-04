import { useEffect, useEffectEvent, useState } from "react";
import { CLOSE_TOKEN_EXPIRED, type ServerMessage } from "@shared/socket-messages";
import { fetchWsTicket } from "../api";
import { WS_URL } from "../config";

/**
 * Who else has the notes page open, live over a WebSocket.
 *
 * `new WebSocket(url)` cannot send an Authorization header, so the token cannot
 * go with it. Instead:
 *   1. ask the API for a one-time ticket, with the token, over normal HTTP;
 *   2. open the WebSocket with the ticket in the URL. The API checks it before
 *      the upgrade, and a ticket works once, for 30 seconds.
 * When the token expires, the API closes the socket with CLOSE_TOKEN_EXPIRED,
 * and `onExpired` sends the user back to the login page.
 *
 * The effect pattern of week 6's useGallerySocket: start in the effect, stop in
 * the cleanup. Under StrictMode the effect runs twice on mount: the first run's
 * ticket is simply never used, and the API forgets it after 30 seconds.
 */
export function useOnlineUsers(onExpired: () => void): string[] {
  const [users, setUsers] = useState<string[]>([]);

  // Always the latest onExpired, without making it a dependency (week 6).
  const handleExpired = useEffectEvent(onExpired);

  useEffect(() => {
    let socket: WebSocket | undefined;
    let stopped = false;

    fetchWsTicket()
      .then(({ ticket }) => {
        if (stopped) return; // the component left the page while we waited
        socket = new WebSocket(`${WS_URL}?ticket=${encodeURIComponent(ticket)}`);

        socket.addEventListener("message", (event: MessageEvent) => {
          // Never trust the network: a message that is not JSON is ignored.
          let message: ServerMessage;
          try {
            message = JSON.parse(String(event.data)) as ServerMessage;
          } catch {
            return;
          }
          if (message.type === "online") setUsers(message.users);
        });

        socket.addEventListener("close", (event: CloseEvent) => {
          if (event.code === CLOSE_TOKEN_EXPIRED) handleExpired();
        });
      })
      // No ticket (401, or the API is down): no live list. The notes request
      // on the same page already handles a 401 by logging the user out.
      .catch(() => setUsers([]));

    return () => {
      stopped = true;
      socket?.close();
    };
  }, []);

  return users;
}
