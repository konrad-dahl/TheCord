// The composer's file flow: the attach button, the chips with their progress and errors, the limit of five, taking a
// file out, and sending a message that is only files. The upload itself is a stand-in whose answers the test controls.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import { MAX_FILE_BYTES, type AttachmentWire } from "@/lib/attachments";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface FakeUpload {
  url: string;
  file: File;
  progress: (fraction: number) => void;
  resolve: (attachment: AttachmentWire) => void;
  reject: (error: Error) => void;
  aborted: boolean;
}
const uploads = vi.hoisted(() => ({ list: [] as unknown[] }));

vi.mock("@/lib/upload-client", () => {
  class UploadAborted extends Error {
    constructor() {
      super("Upload aborted");
      this.name = "UploadAborted";
    }
  }
  return {
    UploadAborted,
    uploadFile: (url: string, file: File, progress: (fraction: number) => void) => {
      const entry = { url, file, progress, aborted: false } as Record<string, unknown>;
      const promise = new Promise<AttachmentWire>((resolve, reject) => {
        entry.resolve = resolve;
        entry.reject = reject;
      });
      uploads.list.push(entry);
      return {
        promise,
        abort: () => {
          entry.aborted = true;
          (entry.reject as (error: Error) => void)(new UploadAborted());
        },
      };
    },
  };
});

import MessageInput from "@/components/chat/MessageInput";

const sent = () => uploads.list as FakeUpload[];
const PATH = "/api/servers/s1/channels/c1/attachments";

let container: HTMLDivElement;
let root: Root;
let send: ReturnType<typeof vi.fn<(content: string, attachments: AttachmentWire[]) => Promise<void>>>;
let fetchMock: ReturnType<typeof vi.fn>;

async function mount(lang: "en" | "sv" = "en") {
  send = vi.fn(async () => {});
  await act(async () =>
    root.render(
      <I18nProvider lang={lang}>
        <DebugProvider>
          <MessageInput userRole="GUEST" isRestricted={false} onSendMessage={send} attachmentsPath={PATH} members={[]} />
        </DebugProvider>
      </I18nProvider>,
    ),
  );
}

beforeEach(async () => {
  uploads.list.length = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true })));
  vi.stubGlobal("fetch", fetchMock);
  let urls = 0;
  URL.createObjectURL = vi.fn(() => `blob:preview-${++urls}`);
  URL.revokeObjectURL = vi.fn();
  await mount();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const file = (name: string, type = "image/png", size = 1000) => {
  const picked = new File([new Uint8Array(Math.min(size, 16))], name, { type });
  Object.defineProperty(picked, "size", { value: size });
  return picked;
};
const attachment = (n: number, name = `file${n}.png`): AttachmentWire => ({ id: `0b6f2f0e-8c1d-4c55-9a53-1f5a1d2f7a0${n}`, name, type: "image/png", size: 1000 });

const picker = () => container.querySelector<HTMLInputElement>("input[type=file]")!;
const attachButton = () => container.querySelector<HTMLButtonElement>("button.composer-attach")!;
const chips = () => [...container.querySelectorAll<HTMLElement>("li.composer-file")];
const sendButton = () => container.querySelector<HTMLButtonElement>("button.message-send")!;
const textarea = () => container.querySelector<HTMLTextAreaElement>("textarea")!;

const pick = (...files: File[]) =>
  act(async () => {
    Object.defineProperty(picker(), "files", { value: files, configurable: true });
    picker().dispatchEvent(new Event("change", { bubbles: true }));
  });
const type = (text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea(), text);
    textarea().dispatchEvent(new Event("input", { bubbles: true }));
  });
const finish = (index: number, result: AttachmentWire) => act(async () => sent()[index].resolve(result));
const submit = () => act(async () => void container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));

describe("the attach button", () => {
  it("is in the row with the box, labelled, and opens the file picker", async () => {
    expect(attachButton().getAttribute("aria-label")).toBe("Attach files");
    expect(attachButton().closest(".message-input-row")).not.toBeNull();
    expect(picker().multiple).toBe(true);
    const open = vi.spyOn(picker(), "click").mockImplementation(() => {});
    await act(async () => attachButton().click());
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("keeps the real file input out of the tab order and the reading order", () => {
    expect(picker().tabIndex).toBe(-1);
    expect(picker().getAttribute("aria-hidden")).toBe("true");
  });

  it("is in Swedish for a Swedish page", async () => {
    await mount("sv");
    expect(attachButton().getAttribute("aria-label")).toBe("Bifoga filer");
  });
});

describe("picking files", () => {
  it("sends each picked file to the attachments path, one at a time", async () => {
    await pick(file("a.png"), file("b.pdf", "application/pdf"));
    expect(chips()).toHaveLength(2);
    // Only the first is on its way
    expect(sent()).toHaveLength(1);
    expect(sent()[0].url).toBe(PATH);
    expect(sent()[0].file.name).toBe("a.png");
    expect(chips()[0].classList.contains("is-uploading")).toBe(true);
    expect(chips()[1].classList.contains("is-queued")).toBe(true);

    await finish(0, attachment(1, "a.png"));
    expect(sent()).toHaveLength(2);
    expect(sent()[1].file.name).toBe("b.pdf");
  });

  it("shows the progress of the one on its way, as a bar and as text", async () => {
    await pick(file("a.png"));
    await act(async () => sent()[0].progress(0.42));
    const bar = container.querySelector("[role=progressbar]")!;
    expect(bar.getAttribute("aria-valuenow")).toBe("42");
    expect(chips()[0].textContent).toContain("Uploading 42%");
  });

  it("shows a thumbnail of a picked picture and an icon for any other file", async () => {
    await pick(file("a.png"), file("b.pdf", "application/pdf"));
    expect(chips()[0].querySelector("img")!.getAttribute("src")).toBe("blob:preview-1");
    expect(chips()[1].querySelector("img")).toBeNull();
    expect(chips()[1].querySelector("svg")).not.toBeNull();
  });

  it("takes the same file twice after it was taken out: the input is emptied", async () => {
    await pick(file("a.png"));
    expect(picker().value).toBe("");
  });

  it("holds the message back while a file is on its way, and lets it go when the file is there", async () => {
    await pick(file("a.png"));
    expect(sendButton().disabled).toBe(true);
    await type("Se här");
    expect(sendButton().disabled).toBe(true);
    await submit();
    expect(send).not.toHaveBeenCalled();

    await finish(0, attachment(1));
    expect(sendButton().disabled).toBe(false);
  });
});

describe("sending", () => {
  it("sends a message that is only a file, with the file, and empties the composer", async () => {
    await pick(file("a.png"));
    const uploaded = attachment(1, "a.png");
    await finish(0, uploaded);
    expect(sendButton().disabled).toBe(false);

    await act(async () => sendButton().click());
    await submit();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("", [uploaded]);
    expect(chips()).toHaveLength(0);
    // The files are on the message now: they are not taken back from the server
    expect(fetchMock).not.toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview-1");
  });

  it("sends text and files together, the files in the order they were picked", async () => {
    await pick(file("a.png"), file("b.png"));
    await finish(0, attachment(1, "a.png"));
    await finish(1, attachment(2, "b.png"));
    await type("Två bilder");
    await submit();
    expect(send).toHaveBeenCalledWith("Två bilder", [attachment(1, "a.png"), attachment(2, "b.png")]);
    expect(textarea().value).toBe("");
  });

  it("sends plain text with an empty list of files, as before", async () => {
    await type("Hej");
    await submit();
    expect(send).toHaveBeenCalledWith("Hej", []);
  });

  it("will not send an empty message with no file", async () => {
    expect(sendButton().disabled).toBe(true);
    await submit();
    expect(send).not.toHaveBeenCalled();
  });

  it("leaves out a file that failed", async () => {
    await pick(file("a.png"), file("b.png"));
    await finish(0, attachment(1, "a.png"));
    await act(async () => sent()[1].reject(new Error("The file is empty")));
    await submit();
    expect(send).toHaveBeenCalledWith("", [attachment(1, "a.png")]);
  });
});

describe("a refused file", () => {
  it("shows the server's reason on its chip, and the rest still go", async () => {
    await pick(file("a.png"), file("b.png"));
    await act(async () => sent()[0].reject(new Error("The file is larger than 25 MB")));
    expect(chips()[0].classList.contains("is-error")).toBe(true);
    expect(chips()[0].textContent).toContain("Upload failed: The file is larger than 25 MB");
    expect(sent()).toHaveLength(2);
  });

  it("says the refusal as an alert, and only the refusal", async () => {
    await pick(file("a.png"));
    // A file on its way is no alert
    expect(chips()[0].querySelector("[role=alert]")).toBeNull();
    await act(async () => sent()[0].reject(new Error("The file is larger than 25 MB")));
    expect(chips()[0].querySelector("[role=alert]")!.textContent).toBe("Upload failed: The file is larger than 25 MB");
  });

  it("translates the reason on a Swedish page", async () => {
    await mount("sv");
    await pick(file("a.png"));
    await act(async () => sent()[0].reject(new Error("The file is larger than 25 MB")));
    expect(chips()[0].textContent).toContain("Uppladdningen misslyckades: Filen är större än 25 MB");
  });

  it("refuses a file over 25 MB before it is sent at all", async () => {
    await pick(file("stor.zip", "application/zip", MAX_FILE_BYTES + 1));
    expect(sent()).toHaveLength(0);
    expect(chips()[0].classList.contains("is-error")).toBe(true);
    expect(chips()[0].textContent).toContain("The file is larger than 25 MB");
    expect(sendButton().disabled).toBe(true);
  });

  it("takes a file of exactly 25 MB", async () => {
    await pick(file("exakt.zip", "application/zip", MAX_FILE_BYTES));
    expect(sent()).toHaveLength(1);
  });

  it("does not count a refused file against the five", async () => {
    await pick(file("stor.zip", "application/zip", MAX_FILE_BYTES + 1));
    await pick(...[1, 2, 3, 4, 5].map((n) => file(`f${n}.png`)));
    expect(chips().filter((chip) => !chip.classList.contains("is-error"))).toHaveLength(5);
  });
});

describe("the limit of five", () => {
  it("takes five and says so about the sixth, which is not added", async () => {
    await pick(...[1, 2, 3, 4, 5, 6].map((n) => file(`f${n}.png`)));
    expect(chips()).toHaveLength(5);
    expect(container.querySelector(".composer-files-notice")!.textContent).toBe("A message holds at most 5 files");
    expect(attachButton().disabled).toBe(true);
  });

  it("counts the files already in the composer when more are picked", async () => {
    await pick(file("a.png"), file("b.png"), file("c.png"));
    await pick(file("d.png"), file("e.png"), file("f.png"));
    expect(chips()).toHaveLength(5);
    expect(container.querySelector(".composer-files-notice")).not.toBeNull();
  });

  it("gives the room back when a file is taken out, and clears the notice", async () => {
    await pick(...[1, 2, 3, 4, 5, 6].map((n) => file(`f${n}.png`)));
    await act(async () => chips()[4].querySelector<HTMLButtonElement>("button.composer-file-remove")!.click());
    expect(chips()).toHaveLength(4);
    expect(attachButton().disabled).toBe(false);
    expect(container.querySelector(".composer-files-notice")).toBeNull();
  });

  it("says it in Swedish on a Swedish page", async () => {
    await mount("sv");
    await pick(...[1, 2, 3, 4, 5, 6].map((n) => file(`f${n}.png`)));
    expect(container.querySelector(".composer-files-notice")!.textContent).toBe("Ett meddelande kan ha högst 5 filer");
  });
});

describe("taking a file out", () => {
  it("stops an upload that is on its way, and starts the next", async () => {
    await pick(file("a.png"), file("b.png"));
    await act(async () => chips()[0].querySelector<HTMLButtonElement>("button.composer-file-remove")!.click());
    expect(sent()[0].aborted).toBe(true);
    expect(chips()).toHaveLength(1);
    expect(sent()).toHaveLength(2);
    expect(sent()[1].file.name).toBe("b.png");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("deletes a file that was uploaded from the server, so it is not left there", async () => {
    await pick(file("a.png"));
    const uploaded = attachment(1);
    await finish(0, uploaded);
    await act(async () => chips()[0].querySelector<HTMLButtonElement>("button.composer-file-remove")!.click());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/attachments/${uploaded.id}`);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "DELETE" });
    expect(chips()).toHaveLength(0);
    expect(sendButton().disabled).toBe(true);
  });

  it("labels the button with the file's name", async () => {
    await pick(file("a.png"));
    expect(chips()[0].querySelector("button")!.getAttribute("aria-label")).toBe("Remove a.png");
  });

  it("drops what was not sent when the composer goes away, on the server too", async () => {
    await pick(file("a.png"), file("b.png"));
    const uploaded = attachment(1);
    await finish(0, uploaded);
    await act(async () => root.unmount());

    expect(sent()[1].aborted).toBe(true);
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([`/api/attachments/${uploaded.id}`]);
    root = createRoot(container);
  });
});

describe("a note in place of the composer", () => {
  const note = async (alert: boolean) => {
    await act(async () =>
      root.render(
        <I18nProvider lang="en">
          <DebugProvider>
            <MessageInput userRole="GUEST" isRestricted={false} onSendMessage={async () => {}} blockedNote="Could not open it" blockedAlert={alert} />
          </DebugProvider>
        </I18nProvider>,
      ),
    );
    return container.querySelector(".notice p")!;
  };

  it("is an alert when it reports a failure, and plain text otherwise", async () => {
    expect((await note(true)).getAttribute("role")).toBe("alert");
    expect((await note(false)).getAttribute("role")).toBeNull();
  });
});
