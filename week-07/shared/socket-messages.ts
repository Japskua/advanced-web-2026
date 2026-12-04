// Messages the API pushes to its clients over the WebSocket at /ws, as in
// week 6: a discriminated union on `type`, shared by the server and the client.

// Who has the notes page open right now: one email per logged-in user, however
// many tabs they have. Sent to everyone whenever it changes.
export type OnlineMessage = { type: "online"; users: string[] };

export type ServerMessage = OnlineMessage;

// WebSocket close codes 4000–4999 are free for applications. The API closes a
// socket with 4401 ("401 for sockets") when the token it was opened with has
// expired, so the client knows to log in again.
export const CLOSE_TOKEN_EXPIRED = 4401;
