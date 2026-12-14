// Which panel of the phone's row is showing, from where the row is scrolled.
import { describe, expect, it } from "vitest";
import { nearestPanel, requestDrawerOnArrival, takeDrawerOnArrival, type PanelOffsets } from "@/lib/panels";

// A 390 px screen: the drawer and the members are 334 px wide, the chat 390 px
const offsets: PanelOffsets = { drawer: 0, chat: 334, members: 668 };

describe("nearestPanel", () => {
  it("names the panel the row rests on", () => {
    expect(nearestPanel(0, offsets)).toBe("drawer");
    expect(nearestPanel(334, offsets)).toBe("chat");
    expect(nearestPanel(668, offsets)).toBe("members");
  });

  it("changes over at the half-way point of a swipe", () => {
    expect(nearestPanel(160, offsets)).toBe("drawer");
    expect(nearestPanel(168, offsets)).toBe("chat");
    expect(nearestPanel(500, offsets)).toBe("chat");
    expect(nearestPanel(502, offsets)).toBe("members");
  });

  it("rests on the chat when a position is as near to the chat as to another panel", () => {
    expect(nearestPanel(167, offsets)).toBe("chat");
    expect(nearestPanel(501, offsets)).toBe("chat");
  });

  it("names the chat when the row has no room to scroll", () => {
    expect(nearestPanel(0, { drawer: 0, chat: 0, members: 0 })).toBe("chat");
  });
});

describe("a tap on the rail asking for the drawer", () => {
  it("is taken by the page that opens, once", () => {
    requestDrawerOnArrival(1000);
    expect(takeDrawerOnArrival(1500)).toBe(true);
    expect(takeDrawerOnArrival(1500)).toBe(false);
  });

  it("is not taken when nothing asked", () => {
    expect(takeDrawerOnArrival()).toBe(false);
  });

  it("runs out, so a tap that never became a page does not open a drawer later", () => {
    requestDrawerOnArrival(1000);
    expect(takeDrawerOnArrival(1000 + 60_000)).toBe(false);
  });
});
