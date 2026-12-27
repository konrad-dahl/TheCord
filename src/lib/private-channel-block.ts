/**
 * What a person is told while private channels are blocked on an encrypted service (see e2ee-server/private-channels.ts). The
 * routes answer with these and the chat shows them; the Swedish of each is in the dictionary's table of errors.
 */
export const PRIVATE_CHANNELS_UNAVAILABLE = "Private channels are not available yet on an encrypted server";
export const PRIVATE_CHANNEL_CLOSED = "Private channels are closed for new messages on an encrypted server for now. Write in a public channel instead.";
