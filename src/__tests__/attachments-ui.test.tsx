// The files on a message and the viewer: pictures as thumbnails that open at full size, other files as named downloads,
// and a viewer that closes with Escape, with a tap on the backdrop, with its button and with a swipe, as on a phone.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ImageViewer from "@/components/chat/ImageViewer";
import MessageAttachments from "@/components/chat/MessageAttachments";
import { SealedFilesProvider } from "@/components/chat/SealedFiles";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { AttachmentWire } from "@/lib/attachments";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Each file is on a message of its own, which has its id
const of = (id: string) => ({ id, sealed: { messageId: id, index: 0 } });
const photo = (id: string, name = `${id}.png`): AttachmentWire => ({ ...of(id), name, type: "image/png", size: 52_000 });
const pdf: AttachmentWire = { ...of("doc"), name: "Årsrapport 2026 slutlig version.pdf", type: "application/pdf", size: 3_400_000 };
const svg: AttachmentWire = { ...of("vector"), name: "logo.svg", type: "image/svg+xml", size: 1_200 };

let container: HTMLDivElement;
let root: Root;
/** The device: it fetches a file's ciphertext, opens it and answers an address on this page. */
const openFile = vi.fn();

beforeEach(() => {
  openFile.mockReset();
  openFile.mockImplementation(async (messageId: string, index: number) => ({ url: `blob:${messageId}/${index}`, name: "", type: "" }));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const render = (node: React.ReactNode, lang: "en" | "sv" = "en") => act(async () => root.render(<I18nProvider lang={lang}><SealedFilesProvider openFile={openFile}>{node}</SealedFilesProvider></I18nProvider>));

describe("MessageAttachments", () => {
  it("shows a picture as a thumbnail button, from the bytes the device opened", async () => {
    const open = vi.fn();
    await render(<MessageAttachments attachments={[photo("p1", "strand.png")]} onOpenImage={open} />);

    const thumb = container.querySelector<HTMLButtonElement>("button.attachment-thumb")!;
    expect(thumb.getAttribute("aria-label")).toBe("Open image strand.png");
    const img = thumb.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("blob:p1/0");
    expect(openFile).toHaveBeenCalledWith("p1", 0);
    expect(img.getAttribute("alt")).toBe("strand.png");
    expect(img.getAttribute("loading")).toBe("lazy");

    await act(async () => thumb.click());
    expect(open).toHaveBeenCalledWith("p1", thumb);
  });

  it("lays several pictures out as a grid and keeps each one a button", async () => {
    await render(<MessageAttachments attachments={[photo("a"), photo("b"), photo("c")]} onOpenImage={() => {}} />);
    expect(container.querySelector(".attachment-images")!.classList.contains("is-grid")).toBe(true);
    expect(container.querySelectorAll("button.attachment-thumb")).toHaveLength(3);
  });

  it("shows any other file as a row that downloads, with the name, the size and the end of a long name", async () => {
    await render(<MessageAttachments attachments={[pdf]} onOpenImage={() => {}} />);

    const row = container.querySelector<HTMLAnchorElement>("a.attachment-file")!;
    expect(row.textContent).toContain("3.2 MB");
    // The whole name is in the text: the start may be cut by the stylesheet, the end never
    expect(row.querySelector(".file-name-start")!.textContent! + row.querySelector(".file-name-end")!.textContent!).toBe(pdf.name);
    expect(row.querySelector(".file-name-end")!.textContent!.endsWith(".pdf")).toBe(true);
    expect(row.getAttribute("aria-label")).toBe(`Download ${pdf.name}, 3.2 MB`);
    expect(container.querySelector("img")).toBeNull();
  });

  it("opens such a file on the device when it is pressed and not before, and saves it under its own name", async () => {
    const saved: { href: string; download: string }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      saved.push({ href: this.href, download: this.download });
    });
    await render(<MessageAttachments attachments={[pdf]} onOpenImage={() => {}} />);
    expect(openFile).not.toHaveBeenCalled();
    const row = container.querySelector<HTMLAnchorElement>("a.attachment-file")!;
    const press = () => act(async () => void row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
    await press();
    expect(openFile).toHaveBeenCalledWith("doc", 0);
    expect(saved).toEqual([{ href: "blob:doc/0", download: pdf.name }]);
    expect(row.dataset.failed).toBeUndefined();

    // One that cannot be opened says so and saves nothing
    openFile.mockRejectedValueOnce(new Error("it does not open"));
    await press();
    expect(row.dataset.failed).toBe("");
    expect(saved).toHaveLength(1);
  });

  it("never draws an SVG or any type that is not one of the four pictures: it is a download", async () => {
    await render(<MessageAttachments attachments={[svg, { ...pdf, id: "html", name: "x.html", type: "text/html" }]} onOpenImage={() => {}} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelectorAll("a.attachment-file")).toHaveLength(2);
  });

  it("turns a picture that cannot be loaded into a download row, in the same place", async () => {
    await render(<MessageAttachments attachments={[photo("gone", "borta.png")]} onOpenImage={() => {}} />);
    await act(async () => void container.querySelector("img")!.dispatchEvent(new Event("error")));
    expect(container.querySelector("button.attachment-thumb")).toBeNull();
    expect(container.querySelector("a.attachment-file")!.getAttribute("aria-label")).toContain("borta.png");
  });

  it("shows a picture the device cannot open as a download row, and never asks an address for it", async () => {
    openFile.mockRejectedValue(new Error("it does not open"));
    await render(<MessageAttachments attachments={[photo("shut", "stängd.png")]} onOpenImage={() => {}} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("a.attachment-file")!.getAttribute("aria-label")).toContain("stängd.png");
    expect(container.innerHTML).not.toContain("/api/attachments");
  });

  it("speaks Swedish", async () => {
    await render(<MessageAttachments attachments={[photo("p1", "strand.png"), pdf]} onOpenImage={() => {}} />, "sv");
    expect(container.querySelector("button.attachment-thumb")!.getAttribute("aria-label")).toBe("Öppna bilden strand.png");
    expect(container.querySelector("a.attachment-file")!.getAttribute("aria-label")).toBe(`Ladda ner ${pdf.name}, 3.2 MB`);
  });
});

describe("ImageViewer", () => {
  const dialog = () => document.body.querySelector<HTMLElement>("[role=dialog]");
  const stage = () => document.body.querySelector<HTMLElement>(".viewer-stage")!;
  const figure = () => document.body.querySelector<HTMLElement>(".viewer-figure")!;
  const backdrop = () => document.body.querySelector<HTMLElement>(".viewer-backdrop")!;
  const closeButton = () => document.body.querySelector<HTMLButtonElement>("button[aria-label='Close the image']")!;

  /** A pointer event the way a browser makes one: jsdom has no PointerEvent, so a mouse event carries its fields. */
  const pointer = (type: string, target: Element, at: { x?: number; y: number; time: number; id?: number }) =>
    act(async () => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: at.x ?? 100, clientY: at.y });
      Object.defineProperties(event, {
        pointerId: { value: at.id ?? 1 },
        isPrimary: { value: true },
        // React reads a time stamp of 0 as "not set" and uses the clock instead, so the times here start at 1000
        timeStamp: { value: 1000 + at.time },
      });
      target.dispatchEvent(event);
    });

  beforeEach(() => {
    // jsdom has no pointer capture; the viewer asks for it once a swipe starts
    Element.prototype.setPointerCapture = vi.fn();
    Element.prototype.releasePointerCapture = vi.fn();
  });

  async function open(images: AttachmentWire[], startId = images[0].id, opener: HTMLElement | null = null) {
    const onClose = vi.fn();
    await render(<ImageViewer images={images} startId={startId} opener={opener} onClose={onClose} />);
    return onClose;
  }

  it("is a modal dialog on the body, not inside the panel that holds the list, showing the picture whole", async () => {
    await open([photo("p1", "strand.png")]);
    const viewer = dialog()!;
    expect(viewer).not.toBeNull();
    expect(container.contains(viewer)).toBe(false);
    expect(viewer.parentElement).toBe(document.body);
    expect(viewer.getAttribute("aria-modal")).toBe("true");
    expect(viewer.getAttribute("aria-label")).toBe("Image: strand.png");
    expect(viewer.querySelector("img")!.getAttribute("src")).toBe("blob:p1/0");
    // A download link for the original, and no step buttons for a single picture
    expect(viewer.querySelector<HTMLAnchorElement>("a.viewer-button")!.getAttribute("href")).toBe("blob:p1/0");
    expect(viewer.querySelector<HTMLAnchorElement>("a.viewer-button")!.getAttribute("download")).toBe("strand.png");
    expect(viewer.querySelector(".viewer-step")).toBeNull();
  });

  it("puts the focus on the close button", async () => {
    await open([photo("p1")]);
    expect(document.activeElement).toBe(closeButton());
  });

  it("closes with Escape, and the page behind it does not hear the key", async () => {
    const onClose = await open([photo("p1")]);
    const page = vi.fn();
    document.addEventListener("keydown", page);
    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    document.removeEventListener("keydown", page);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(page).not.toHaveBeenCalled();
  });

  it("closes once however many ways are used at once", async () => {
    const onClose = await open([photo("p1")]);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      closeButton().click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes with the close button", async () => {
    const onClose = await open([photo("p1")]);
    await act(async () => closeButton().click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes with a tap on the dark area around the picture, and not with a tap on the picture", async () => {
    const onClose = await open([photo("p1")]);
    await act(async () => document.body.querySelector<HTMLElement>(".viewer-figure img")!.click());
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => stage().click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  describe("a swipe", () => {
    it("follows the finger one to one, fades the backdrop, and closes when it went far enough", async () => {
      const onClose = await open([photo("p1")]);
      await pointer("pointerdown", stage(), { y: 300, time: 0 });
      await pointer("pointermove", stage(), { y: 340, time: 40 });
      expect(figure().style.transform).toBe("translate3d(0, 40px, 0)");
      expect(figure().style.transition).toBe("none");
      await pointer("pointermove", stage(), { y: 420, time: 400 });
      expect(figure().style.transform).toBe("translate3d(0, 120px, 0)");
      expect(Number(backdrop().style.opacity)).toBeLessThan(1);
      expect(Number(backdrop().style.opacity)).toBeGreaterThanOrEqual(0.15);
      expect(onClose).not.toHaveBeenCalled();

      await pointer("pointerup", stage(), { y: 420, time: 410 });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("closes with a swipe upwards as well", async () => {
      const onClose = await open([photo("p1")]);
      await pointer("pointerdown", stage(), { y: 400, time: 0 });
      await pointer("pointermove", stage(), { y: 250, time: 500 });
      await pointer("pointerup", stage(), { y: 250, time: 510 });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("closes with a short, fast flick", async () => {
      const onClose = await open([photo("p1")]);
      await pointer("pointerdown", stage(), { y: 300, time: 0 });
      await pointer("pointermove", stage(), { y: 330, time: 15 });
      await pointer("pointermove", stage(), { y: 360, time: 30 });
      await pointer("pointerup", stage(), { y: 360, time: 35 });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("springs back from a short, slow one and keeps the viewer open", async () => {
      const onClose = await open([photo("p1")]);
      await pointer("pointerdown", stage(), { y: 300, time: 0 });
      await pointer("pointermove", stage(), { y: 330, time: 300 });
      await pointer("pointermove", stage(), { y: 350, time: 800 });
      expect(figure().style.transform).toBe("translate3d(0, 50px, 0)");
      await pointer("pointerup", stage(), { y: 350, time: 810 });

      expect(onClose).not.toHaveBeenCalled();
      // Back to rest through the stylesheet's transition: the inline values are cleared
      expect(figure().style.transform).toBe("");
      expect(figure().style.transition).toBe("");
      expect(backdrop().style.opacity).toBe("");
    });

    it("is not a tap on the backdrop when it ends", async () => {
      const onClose = await open([photo("p1")]);
      await pointer("pointerdown", stage(), { y: 300, time: 0 });
      await pointer("pointermove", stage(), { y: 340, time: 400 });
      await pointer("pointerup", stage(), { y: 340, time: 410 });
      // The click a browser fires after the finger lifts
      await act(async () => stage().click());
      expect(onClose).not.toHaveBeenCalled();
      // The next tap is one
      await act(async () => stage().click());
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("leaves a sideways drag alone", async () => {
      const onClose = await open([photo("p1")]);
      await pointer("pointerdown", stage(), { x: 100, y: 300, time: 0 });
      await pointer("pointermove", stage(), { x: 260, y: 310, time: 300 });
      await pointer("pointerup", stage(), { x: 260, y: 310, time: 310 });
      expect(figure().style.transform).toBe("");
      expect(onClose).not.toHaveBeenCalled();
    });

    it("does not start from a press on a button", async () => {
      const onClose = await open([photo("p1")]);
      await pointer("pointerdown", closeButton(), { y: 20, time: 0 });
      await pointer("pointermove", stage(), { y: 300, time: 100 });
      await pointer("pointerup", stage(), { y: 300, time: 110 });
      expect(figure().style.transform).toBe("");
      expect(onClose).not.toHaveBeenCalled();
    });

    it("is cancelled by the system without closing", async () => {
      const onClose = await open([photo("p1")]);
      await pointer("pointerdown", stage(), { y: 300, time: 0 });
      await pointer("pointermove", stage(), { y: 500, time: 100 });
      await pointer("pointercancel", stage(), { y: 500, time: 110 });
      expect(onClose).not.toHaveBeenCalled();
      expect(figure().style.transform).toBe("");
    });

    it("leaves with an animation when the browser has one, and closes when it ends", async () => {
      let finish!: () => void;
      const finished = new Promise<void>((resolve) => (finish = resolve));
      const animate = vi.fn(() => ({ finished }));
      Element.prototype.animate = animate as unknown as Element["animate"];
      try {
        const onClose = await open([photo("p1")]);
        await pointer("pointerdown", stage(), { y: 300, time: 0 });
        await pointer("pointermove", stage(), { y: 480, time: 300 });
        await pointer("pointerup", stage(), { y: 480, time: 310 });
        // The picture and the backdrop each get an exit; the viewer closes when they have finished
        expect(animate).toHaveBeenCalledTimes(2);
        expect(onClose).not.toHaveBeenCalled();
        await act(async () => finish());
        expect(onClose).toHaveBeenCalledTimes(1);
      } finally {
        delete (Element.prototype as { animate?: unknown }).animate;
      }
    });

    it("closes at once, with no animation, for a person who asked for less motion", async () => {
      const animate = vi.fn(() => ({ finished: Promise.resolve() }));
      Element.prototype.animate = animate as unknown as Element["animate"];
      window.matchMedia = vi.fn((query: string) => ({ matches: query.includes("reduce"), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
      try {
        const onClose = await open([photo("p1")]);
        await act(async () => closeButton().click());
        expect(animate).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledTimes(1);
      } finally {
        delete (Element.prototype as { animate?: unknown }).animate;
        delete (window as { matchMedia?: unknown }).matchMedia;
      }
    });
  });

  describe("more than one picture", () => {
    const three = [photo("a", "ett.png"), photo("b", "två.png"), photo("c", "tre.png")];

    it("opens on the one that was pressed and steps with the arrow keys, stopping at the ends", async () => {
      await open(three, "b");
      const shown = () => document.body.querySelector(".viewer-figure img")!.getAttribute("src");
      const count = () => document.body.querySelector(".viewer-count")!.textContent;
      expect(shown()).toBe("blob:b/0");
      expect(count()).toBe("2 of 3");

      const press = (key: string) => act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
      await press("ArrowRight");
      expect(shown()).toBe("blob:c/0");
      await press("ArrowRight");
      expect(shown()).toBe("blob:c/0");
      await press("ArrowLeft");
      await press("ArrowLeft");
      await press("ArrowLeft");
      expect(shown()).toBe("blob:a/0");
      expect(count()).toBe("1 of 3");
    });

    it("steps with the two buttons, which are disabled at the ends", async () => {
      await open(three, "a");
      const previous = document.body.querySelector<HTMLButtonElement>("button[aria-label='Previous image']")!;
      const next = document.body.querySelector<HTMLButtonElement>("button[aria-label='Next image']")!;
      expect(previous.disabled).toBe(true);
      expect(next.disabled).toBe(false);
      await act(async () => next.click());
      expect(document.body.querySelector(".viewer-figure img")!.getAttribute("src")).toBe("blob:b/0");
      expect(previous.disabled).toBe(false);
    });

    it("keeps Tab inside the viewer", async () => {
      await open(three, "a");
      const buttons = [...document.body.querySelectorAll<HTMLElement>("button:not(:disabled), a[href]")];
      buttons[buttons.length - 1].focus();
      await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })));
      expect(document.activeElement).toBe(buttons[0]);
      await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true })));
      expect(document.activeElement).toBe(buttons[buttons.length - 1]);
    });
  });

  it("gives the focus back to the thumbnail that opened it, and leaves nothing on the body", async () => {
    const thumb = document.createElement("button");
    document.body.appendChild(thumb);
    await open([photo("p1")], "p1", thumb);
    expect(document.activeElement).toBe(closeButton());

    await act(async () => root.render(<I18nProvider lang="en">{null}</I18nProvider>));
    expect(document.activeElement).toBe(thumb);
    expect(dialog()).toBeNull();
    thumb.remove();
  });

  it("stops listening for keys when it is gone", async () => {
    const onClose = await open([photo("p1")]);
    await act(async () => root.render(<I18nProvider lang="en">{null}</I18nProvider>));
    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("speaks Swedish", async () => {
    await render(<ImageViewer images={[photo("p1", "strand.png"), photo("p2")]} startId="p1" opener={null} onClose={() => {}} />, "sv");
    expect(dialog()!.getAttribute("aria-label")).toBe("Bild: strand.png");
    expect(document.body.querySelector("button[aria-label='Stäng bilden']")).not.toBeNull();
    expect(document.body.querySelector(".viewer-count")!.textContent).toBe("1 av 2");
  });
});
