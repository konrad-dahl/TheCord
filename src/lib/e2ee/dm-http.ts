import type { Fetch } from "./api";
import { ApiError } from "./api";
import type { FileTransport } from "./dm";

/**
 * Where an encrypted file goes: the conversation's attachment route takes the ciphertext as the body (the server stores it as it
 * comes and reads no type), the attachment route gives it back, and the browser says when the message naming it was stored.
 * The request carries no file name: the name is inside the encrypted message.
 */
export class HttpFileTransport implements FileTransport {
  constructor(private fetchFn: Fetch) {}

  private async check(response: Response, where: string): Promise<Response> {
    if (response.ok) return response;
    let body: Record<string, unknown> = {};
    try {
      body = (await response.json()) as Record<string, unknown>;
    } catch {
      // no JSON body
    }
    throw new ApiError(response.status, body, where);
  }

  async upload(conversationId: string, ciphertext: Uint8Array): Promise<string> {
    const response = await this.check(
      await this.fetchFn(`/api/conversations/${conversationId}/attachments`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/octet-stream" }, body: ciphertext as unknown as BodyInit }),
      "POST attachments",
    );
    return ((await response.json()) as { attachment: { id: string } }).attachment.id;
  }

  async uploadToChannel(serverId: string, channelId: string, ciphertext: Uint8Array): Promise<string> {
    const response = await this.check(
      await this.fetchFn(`/api/servers/${serverId}/channels/${channelId}/attachments`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/octet-stream" }, body: ciphertext as unknown as BodyInit }),
      "POST channel attachments",
    );
    return ((await response.json()) as { attachment: { id: string } }).attachment.id;
  }

  async download(attachmentId: string): Promise<Uint8Array> {
    const response = await this.check(await this.fetchFn(`/api/attachments/${attachmentId}`, { credentials: "same-origin" }), "GET attachment");
    return new Uint8Array(await response.arrayBuffer());
  }

  async sent(attachmentId: string): Promise<void> {
    await this.check(await this.fetchFn(`/api/attachments/${attachmentId}/sent`, { method: "POST", credentials: "same-origin" }), "POST attachment sent");
  }

  async remove(attachmentId: string): Promise<void> {
    await this.check(await this.fetchFn(`/api/attachments/${attachmentId}`, { method: "DELETE", credentials: "same-origin" }), "DELETE attachment");
  }
}
