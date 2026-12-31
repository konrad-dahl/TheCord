import type { ReactNode } from "react";
import type { AttachmentWire } from "@/lib/attachments";
import type { PublicUser } from "@/lib/public-user";
import type { ReplyQuote } from "@/lib/reply";
import type { VoiceKeySource } from "@/lib/voice/types";
import type { ClientMessage } from "./ChatContainer";
import type { SearchHit, SearchState } from "./MessageSearch";
import type { Upload } from "./useAttachments";

/**
 * How the channel pages read and write messages. They know nothing of keys: they are handed these functions, made by
 * EncryptedServerWorkspace, the one place that talks to the device. With the encryption switch off none is handed and there are no
 * messages.
 * Every function answers what the device now holds, in the shapes the lists and the composer already use.
 */
export interface SealedChannels {
  /**
   * Seals and sends a message; answers it as the device now reads it. One the group cannot take yet answers with the status
   * `WAITING`, and `page` lists it that way until it has gone. An edit, a delete or a reaction that has to wait throws, with
   * words for the person.
   */
  send(channelId: string, input: { content: string; replyTo: ReplyQuote | null; attachments: AttachmentWire[] }): Promise<ClientMessage>;
  edit(channelId: string, messageId: string, content: string): Promise<{ content: string; editedAt: string }>;
  remove(channelId: string, messageId: string): Promise<void>;
  /** Puts this person's reaction on, or takes it off. */
  react(channelId: string, messageId: string, emoji: string, on: boolean): Promise<void>;
  /** The page of messages the device holds before `beforeId`, oldest first. */
  older(channelId: string, beforeId: string): Promise<ClientMessage[]>;
  /** Encrypts a picked file here and uploads the ciphertext; the answer's attachment carries what the message needs. */
  upload(channelId: string, file: File, onProgress: (fraction: number) => void): Upload;
  /** Fetches and opens a file of a message, and answers an address the browser can show or download (an object URL). */
  openFile(messageId: string, index: number): Promise<{ url: string; name: string; type: string }>;
}

/** What is unread in a channel, as the device counts it from the messages it has opened. */
export interface SealedUnread {
  count: number;
  mentions: number;
  /** Unread answers to this person's own messages. */
  replies: number;
}

/** A channel as the server lists it: after the switch its `name` is the row's id and the real name is `nameSealed`. */
export interface SealedListed {
  id: string;
  name: string;
  nameSealed?: string | null;
}

/** The sealed names of the server's channels, opened on the device with the name key (names.channelNames, names.searchChannels). */
export interface SealedNames {
  /** The opened name of each channel that has a sealed one, by id; null for a channel this device cannot open yet (no key, or the name does not check). */
  channels(list: SealedListed[]): Promise<Record<string, string | null>>;
  /** The ids of the channels whose opened name matches the query. The server is never asked, so it learns no query. */
  search(list: SealedListed[], query: string): Promise<string[]>;
}

export type SealChannelName = (channelId: string, name: string) => Promise<string>;

export interface SealedServer {
  /** The names of the channels of a server that was switched; absent where nothing is sealed. */
  names?: SealedNames;
  /**
   * Seals a channel's name under the newest name key this device holds, for the routes that make and rename channels. Throws, with
   * words for the person, while this device cannot. Absent only for a server that is not switched, as far as this device knows too.
   */
  sealChannelName?: SealChannelName;
  /**
   * For the owner of a server that is not switched yet: waits for this page to seal the server's names, and answers what seals the
   * new one. Undefined when the server still keeps readable names afterwards. Asked right before a name is sent.
   */
  sealNamesFirst?: () => Promise<SealChannelName | undefined>;
  /**
   * While set, this stands in the chat's place (the identity screens, or a note that the device is not in the server's group yet):
   * no message is read and none can be sent. Null once the device can read and write.
   */
  gate: ReactNode | null;
  /**
   * Set while the server says something this device knows to be untrue: that its chat is not encrypted, or that a server whose sealed
   * name this device has opened has a readable one. These words stand in the composer's place, and nothing is written.
   */
  stopped?: string | null;
  /** A note over the messages while there is something the person should know (a member's client on another build); null otherwise. */
  notice?: ReactNode | null;
  channels: SealedChannels;
  /** The keys of the server's calls. Without them there is no call. */
  voice: VoiceKeySource;
  /** The newest messages of a channel as the device holds them, or all of them when `around` names a message (the device has them all). */
  page(channelId: string, around: string | null): Promise<{ messages: ClientMessage[]; hasOlder: boolean }>;
  unread(): Promise<Record<string, SealedUnread>>;
  /** This person has read the channel up to the message group number `upTo`. */
  markRead(channelId: string, upTo: number): Promise<void>;
  /** Searches the decrypted messages on the device. The cursor is the number of hits already shown. */
  search(state: SearchState, cursor: string | null): Promise<{ results: SearchHit[]; nextCursor: string | null }>;
  /**
   * The server's members, their roles and its channels as the page holds them now: what an author, a quote, a reaction and a search
   * hit are shown as. The channels are the ones the person may read, and the private ones among them take nothing written.
   */
  sync(input: { members: PublicUser[]; roles: Record<string, string>; channels: { id: string; name: string; isPrivate: boolean }[] }): void;
  /** Called when the device took in new messages (from the live stream's content-free event). */
  subscribe(listener: () => void): () => void;
}
