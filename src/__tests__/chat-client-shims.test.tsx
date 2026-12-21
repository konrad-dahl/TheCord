// The chat client's stand-ins for next/link, next/navigation and next/dynamic (src/chat-client/shims): a link goes to an address
// without a page load, the router's refresh reads the page's data again, and a dynamic component is drawn once its code has loaded.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import dynamic from "../chat-client/shims/dynamic";
import Link from "../chat-client/shims/link";
import { setOwnedPaths, setPageLoader } from "../chat-client/shims/location";
import { MemberRole as shimRole } from "../chat-client/shims/prisma-client";
import { MemberRole } from "@prisma/client";
import { usePathname, useRouter, useSearchParams } from "../chat-client/shims/navigation";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  window.scrollTo = vi.fn();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const mount = (node: React.ReactNode) => act(() => root.render(node));
const button = (label: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === label) as HTMLButtonElement;
const click = (el: Element, init: MouseEventInit = {}) => {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
  act(() => {
    el.dispatchEvent(event);
  });
  return event;
};
const text = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent;

const routers = new Set<unknown>();
function Where() {
  const router = useRouter();
  const params = useSearchParams();
  routers.add(router);
  return (
    <div>
      <span data-testid="at">{usePathname()}</span>
      <span data-testid="q">{params.get("q") ?? ""}</span>
      <button onClick={() => router.refresh()}>refresh</button>
      <button onClick={() => router.push("/en/servers?q=1")}>push</button>
      <button onClick={() => router.replace("/meddelanden")}>replace</button>
    </div>
  );
}

describe("next/navigation stand-in", () => {
  it("refresh calls the page's loader, and does nothing before one is registered or after it is removed", () => {
    mount(<Where />);
    click(button("refresh"));
    const load = vi.fn();
    const off = setPageLoader(load);
    click(button("refresh"));
    expect(load).toHaveBeenCalledTimes(1);
    off();
    click(button("refresh"));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("keeps one router object, and follows push, replace and the address bar", () => {
    mount(<Where />);
    click(button("push"));
    expect(text("at")).toBe("/en/servers");
    expect(text("q")).toBe("1");
    click(button("replace"));
    expect(text("at")).toBe("/meddelanden");
    expect(window.location.pathname).toBe("/meddelanden");
    act(() => {
      window.history.pushState(null, "", "/servers/s1");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(text("at")).toBe("/servers/s1");
    expect(routers.size).toBe(1);
  });
});

describe("next/link stand-in", () => {
  it("goes to an address of this origin without a page load, and leaves a modified click and another origin to the browser", () => {
    mount(
      <>
        <Where />
        <Link href="/en/servers" className="x">here</Link>
        <Link href={{ pathname: "/en/messages", query: { a: "1" } }}>object</Link>
        <Link href="https://example.test/out">out</Link>
      </>,
    );
    const links = Array.from(host.querySelectorAll("a"));
    expect(links[0].getAttribute("href")).toBe("/en/servers");
    expect(links[0].className).toBe("x");
    expect(click(links[0]).defaultPrevented).toBe(true);
    expect(text("at")).toBe("/en/servers");
    expect(click(links[0], { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(links[1].getAttribute("href")).toBe("/en/messages?a=1");
    expect(click(links[2]).defaultPrevented).toBe(false);
  });
});

describe("the paths the app draws itself", () => {
  afterEach(() => setOwnedPaths(null));

  it("leaves a link and a router call for any other path of this origin to the browser", () => {
    setOwnedPaths((pathname) => pathname.startsWith("/servers"));
    mount(
      <>
        <Where />
        <Link href="/servers/s1">own</Link>
        <Link href="/settings">settings</Link>
      </>,
    );
    const links = Array.from(host.querySelectorAll("a"));
    expect(click(links[0]).defaultPrevented).toBe(true);
    expect(text("at")).toBe("/servers/s1");
    expect(click(links[1]).defaultPrevented).toBe(false);
    expect(text("at")).toBe("/servers/s1");
  });

  it("is every path while none is registered", () => {
    mount(<><Where /><Link href="/settings">settings</Link></>);
    expect(click(host.querySelector("a")!).defaultPrevented).toBe(true);
    expect(text("at")).toBe("/settings");
  });
});

describe("the role enum in the bundle", () => {
  it("is the enum of the schema (the real package resolves to a file the generated client writes, which the build does not wait for)", () => {
    expect(shimRole).toEqual({ ...MemberRole });
  });
});

describe("next/dynamic stand-in", () => {
  it("draws the component once its code has loaded, with its props", async () => {
    const Later = dynamic(() => Promise.resolve({ default: ({ name }: { name: string }) => <p>hello {name}</p> }));
    await act(async () => root.render(<Later name="ada" />));
    expect(host.textContent).toBe("hello ada");
  });
});
