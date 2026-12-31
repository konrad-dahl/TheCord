// The invite page for a link of a server on end-to-end encryption: `/invite#<token>.<key>`. Only the token is sent; the server answers the
// sealed card of the link and the page opens it with the key, which never leaves the browser. A link with no key, or a key that does not
// open the card, shows a neutral placeholder and never the server's id.
import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import InviteRedeem from "@/components/invite/InviteRedeem";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary } from "@/i18n/dictionary";
import { toB64u } from "@/lib/e2ee/bytes";
import { keepInviteLink } from "@/lib/invite-return";
import { inviteFragment, newInviteKey, sealInviteCard } from "@/lib/e2ee/invite";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const TOKEN = "Yc5JfA8uQeAbCdEfGhIjKlMn";
const SERVER_ID = "5e5e5e5e-5555-4555-8555-555555555555";
const NAME = "Konrad's secret club";
let container: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn();
const reply = (body: unknown, ok = true) => ({ ok, json: async () => body });

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock.mockReset();
  router.push.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  window.location.hash = "";
});

const show = async () => {
  await act(async () => {
    root.render(
      <I18nProvider lang="en">
        <InviteRedeem />
      </I18nProvider>,
    );
  });
};
const sealed = async (key: Uint8Array) => toB64u(await sealInviteCard(key, { name: NAME }));
const okCard = (encryptedPreview: string) => reply({ state: "ok", serverId: SERVER_ID, serverName: "", memberCount: 0, needsApproval: true, encryptedPreview });
const everythingSent = () => JSON.stringify(fetchMock.mock.calls);

describe("the invite card of a server on end-to-end encryption", () => {
  it("opens the sealed card with the key in the fragment, sends the token alone and never the key", async () => {
    const key = newInviteKey();
    window.location.hash = `#${inviteFragment({ token: TOKEN, key })}`;
    fetchMock.mockResolvedValueOnce(okCard(await sealed(key)));
    await show();
    await vi.waitFor(() => expect(container.querySelector("h1")?.textContent).toBe(NAME));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ token: TOKEN });
    // The sealed server has no member count anyone with only the link may read, so none is drawn
    expect(container.textContent!.replace(dictionary.en.invite.operator, "")).not.toMatch(/\b0 members?\b|\bmember/i);
    expect(container.textContent).toContain(dictionary.en.invite.needsApprovalText);
    expect(container.textContent).not.toContain(SERVER_ID);

    // The request to join carries the token, and the waiting card that follows is the server's name, which the server did not send
    fetchMock.mockResolvedValueOnce(reply({ outcome: "pending", serverName: "" }));
    await act(async () => (container.querySelector("button.btn") as HTMLButtonElement).click());
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ token: TOKEN });
    expect(container.textContent).toContain(dictionary.en.invite.pendingText(NAME));
    expect(everythingSent()).not.toContain(toB64u(key));
  });

  it("shows a neutral placeholder, never the id, for a link that has no key", async () => {
    window.location.hash = `#${TOKEN}`;
    fetchMock.mockResolvedValueOnce(okCard(await sealed(newInviteKey())));
    await show();
    await vi.waitFor(() => expect(container.querySelector("h1")?.textContent).toBe(dictionary.en.sealedChannels.serverNameLocked));
    expect(container.textContent).not.toContain(NAME);
    expect(container.textContent).not.toContain(SERVER_ID);
  });

  it("shows the placeholder for a card the key does not open", async () => {
    window.location.hash = `#${inviteFragment({ token: TOKEN, key: newInviteKey() })}`;
    fetchMock.mockResolvedValueOnce(okCard(await sealed(newInviteKey())));
    await show();
    await vi.waitFor(() => expect(container.querySelector("h1")?.textContent).toBe(dictionary.en.sealedChannels.serverNameLocked));
    expect(container.textContent).not.toContain(NAME);
  });

  it("opens the card for somebody who waits for an answer and comes back to the link", async () => {
    const key = newInviteKey();
    window.location.hash = `#${inviteFragment({ token: TOKEN, key })}`;
    fetchMock.mockResolvedValueOnce(reply({ state: "pending", serverName: "", encrypted: true, encryptedPreview: await sealed(key) }));
    await show();
    await vi.waitFor(() => expect(container.textContent).toContain(dictionary.en.invite.pendingSetUp(NAME)));
    expect(container.textContent).toContain(dictionary.en.invite.pendingSetUpButton);
  });

  it("survives the sign-in without the sign-in seeing it: the fragment waits in the tab and is put back once", async () => {
    const key = newInviteKey();
    const fragment = inviteFragment({ token: TOKEN, key });
    window.location.hash = `#${fragment}`;
    keepInviteLink();
    expect(window.location.href).not.toContain(TOKEN);
    expect(window.location.hash).toBe("");

    // what Clerk leaves in the address on the way back is no invite, and does not stand in its place
    window.location.hash = "#/sso-callback";
    fetchMock.mockResolvedValueOnce(okCard(await sealed(key)));
    await show();
    await vi.waitFor(() => expect(container.querySelector("h1")?.textContent).toBe(NAME));
    expect(window.location.hash).toBe(`#${fragment}`);
    expect(sessionStorage.length).toBe(0);
  });

  it("lets a link in the address win over one that was kept, and forgets the kept one", async () => {
    window.location.hash = "#keptLinkFromEarlier1234";
    keepInviteLink();
    window.location.hash = `#${TOKEN}`;
    fetchMock.mockResolvedValue(reply({ state: "invalid" }));
    await show();
    expect(window.location.hash).toBe(`#${TOKEN}`);
    expect(sessionStorage.length).toBe(0);
  });
});
