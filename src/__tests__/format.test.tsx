// The message parser and what is drawn from it: every construct, nesting, and the rule that nothing in a message is
// ever markup. The renderer is run to static HTML and the HTML is read, since that is what reaches the page.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { parseInline, parseMessage, type Block, type Inline } from "@/lib/format";
import MessageText from "@/components/chat/MessageText";

const text = (value: string): Inline => ({ type: "text", text: value });
const inline = (value: string) => parseInline(value);
const names = new Map([
  ["u-alice", "Alice"],
  ["u-bob", "Bob"],
]);
const html = (content: string) =>
  renderToStaticMarkup(<MessageText content={content} names={names} deletedLabel="Deleted user" viewerId="u-bob" />);

describe("parseMessage: every construct", () => {
  it("leaves plain text as one text node", () => {
    expect(inline("hello there")).toEqual([text("hello there")]);
  });

  it("reads **bold**", () => {
    expect(inline("a **bold** word")).toEqual([text("a "), { type: "strong", children: [text("bold")] }, text(" word")]);
  });

  it("reads *italic*", () => {
    expect(inline("an *italic* word")).toEqual([text("an "), { type: "em", children: [text("italic")] }, text(" word")]);
  });

  it("reads `inline code` and keeps what is inside as written", () => {
    expect(inline("run `ls **-la**` now")).toEqual([text("run "), { type: "code", text: "ls **-la**" }, text(" now")]);
  });

  it("reads a fenced code block, with and without a language", () => {
    expect(parseMessage("before\n```\nline 1\nline 2\n```\nafter")).toEqual([
      { type: "text", children: [text("before")] },
      { type: "code", text: "line 1\nline 2", lang: null },
      { type: "text", children: [text("after")] },
    ]);
    expect(parseMessage("```ts\nconst a = 1;\n```")).toEqual([{ type: "code", text: "const a = 1;", lang: "ts" }]);
  });

  it("reads a fence on one line", () => {
    expect(parseMessage("```npm test```")).toEqual([{ type: "code", text: "npm test", lang: null }]);
  });

  it("reads an http and an https address as a link", () => {
    expect(inline("see http://a.test/x and https://b.test/y?q=1#z")).toEqual([
      text("see "),
      { type: "link", href: "http://a.test/x", text: "http://a.test/x" },
      text(" and "),
      { type: "link", href: "https://b.test/y?q=1#z", text: "https://b.test/y?q=1#z" },
    ]);
  });

  it("leaves the punctuation of the sentence out of the link", () => {
    expect(inline("go to https://a.test/page.")).toEqual([text("go to "), { type: "link", href: "https://a.test/page", text: "https://a.test/page" }, text(".")]);
    expect(inline("(see https://a.test/a)")).toEqual([text("(see "), { type: "link", href: "https://a.test/a", text: "https://a.test/a" }, text(")")]);
    expect(inline("https://a.test/w_(x)")).toEqual([{ type: "link", href: "https://a.test/w_(x)", text: "https://a.test/w_(x)" }]);
  });

  it("reads a mention token as a mention", () => {
    expect(inline("hi <@u-alice>!")).toEqual([text("hi "), { type: "mention", userId: "u-alice" }, text("!")]);
  });
});

describe("parseMessage: nesting", () => {
  it("puts italic inside bold", () => {
    expect(inline("**a *b* c**")).toEqual([{ type: "strong", children: [text("a "), { type: "em", children: [text("b")] }, text(" c")] }]);
  });

  it("puts bold inside italic", () => {
    expect(inline("*a **b** c*")).toEqual([{ type: "em", children: [text("a "), { type: "strong", children: [text("b")] }, text(" c")] }]);
  });

  it("reads ***both*** as bold italic", () => {
    expect(inline("***both***")).toEqual([{ type: "strong", children: [{ type: "em", children: [text("both")] }] }]);
  });

  it("closes bold and italic that end together", () => {
    expect(inline("**a *b***")).toEqual([{ type: "strong", children: [text("a "), { type: "em", children: [text("b")] }] }]);
    expect(inline("*a **b***")).toEqual([{ type: "em", children: [text("a "), { type: "strong", children: [text("b")] }] }]);
  });

  it("keeps code, links and mentions working inside bold and italic", () => {
    expect(inline("**use `x` now**")).toEqual([{ type: "strong", children: [text("use "), { type: "code", text: "x" }, text(" now")] }]);
    expect(inline("*see https://a.test*")).toEqual([{ type: "em", children: [text("see "), { type: "link", href: "https://a.test/", text: "https://a.test" }] }]);
    expect(inline("**hello <@u-alice>**")).toEqual([{ type: "strong", children: [text("hello "), { type: "mention", userId: "u-alice" }] }]);
    expect(inline("*<@u-bob> is here*")).toEqual([{ type: "em", children: [{ type: "mention", userId: "u-bob" }, text(" is here")] }]);
  });

  it("does not close emphasis inside code", () => {
    expect(inline("**a `**` b**")).toEqual([{ type: "strong", children: [text("a "), { type: "code", text: "**" }, text(" b")] }]);
  });

  it("formats each line of a message that has several", () => {
    const [block] = parseMessage("**one**\n*two*") as Extract<Block, { type: "text" }>[];
    expect(block.children).toEqual([{ type: "strong", children: [text("one")] }, text("\n"), { type: "em", children: [text("two")] }]);
  });
});

describe("parseMessage: what stays text", () => {
  it.each([
    ["a lone star", "2 * 3 * 4", "2 * 3 * 4"],
    ["an unclosed bold", "**never closed", "**never closed"],
    ["an unclosed italic", "*never closed", "*never closed"],
    ["stars with a space inside", "** not bold **", "** not bold **"],
    ["an unclosed backtick", "a ` b", "a ` b"],
    ["an empty code span", "a `` b", "a `` b"],
    ["three stars with no closer", "***", "***"],
    ["a star at the end", "end*", "end*"],
  ])("leaves %s as typed", (_what, value, expected) => {
    expect(inline(value)).toEqual([text(expected)]);
  });

  it("leaves an unclosed fence as typed", () => {
    expect(parseMessage("```\nno end")).toEqual([{ type: "text", children: [text("```\nno end")] }]);
  });

  it("does not link an address inside a longer word", () => {
    expect(inline("xhttps://a.test")).toEqual([text("xhttps://a.test")]);
  });

  it("does not turn a token of the wrong shape into a mention", () => {
    expect(inline("<@>")).toEqual([text("<@>")]);
    expect(inline("<@a b>")).toEqual([text("<@a b>")]);
  });
});

describe("parseMessage: raw HTML and unsafe addresses", () => {
  it("keeps HTML as text in the tree", () => {
    expect(inline("<script>alert(1)</script>")).toEqual([text("<script>alert(1)</script>")]);
    expect(inline("<img src=x onerror=alert(1)>")).toEqual([text("<img src=x onerror=alert(1)>")]);
  });

  it.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "ftp://a.test/x",
    "//evil.test/x",
    "[click](javascript:alert(1))",
    "<a href=\"javascript:alert(1)\">x</a>",
  ])("never links %s", (value) => {
    const found = JSON.stringify(inline(value));
    expect(found).not.toContain('"type":"link"');
  });

  it("links an address only when it parses as http or https", () => {
    expect(inline("http://")).toEqual([text("http://")]);
    expect(inline("https:// nope")).toEqual([text("https:// nope")]);
    const [link] = inline("https://a.test/path") as Extract<Inline, { type: "link" }>[];
    expect(link.href).toBe("https://a.test/path");
  });

  it("never hands anything but an http(s) address to a link, whatever the text (a fuzz)", () => {
    const pieces = ["*", "**", "`", "```", "<@u-alice>", "<", ">", "http://a.test", "https://b.test/x)", "javascript:x", " ", "\n", "a", "(", ")", "[", "](", "\\", "data:x"];
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
    const walk = (nodes: Inline[]) => {
      for (const node of nodes) {
        if (node.type === "link") expect(node.href).toMatch(/^https?:\/\//);
        if (node.type === "strong" || node.type === "em") walk(node.children);
      }
    };
    for (let round = 0; round < 400; round++) {
      let input = "";
      for (let i = 0, n = 1 + (next() % 18); i < n; i++) input += pieces[next() % pieces.length];
      for (const block of parseMessage(input)) if (block.type === "text") walk(block.children);
    }
  });

  it("parses a long run of stars without taking noticeable time", () => {
    const started = Date.now();
    parseMessage("*a ".repeat(600));
    parseMessage("**a *b ".repeat(280));
    parseMessage("*".repeat(2000));
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("parseMessage: code blocks keep their contents literal", () => {
  it("keeps stars, backticks, links and tokens as written", () => {
    const [block] = parseMessage("```\n**not bold** *nor this* `x` https://a.test <@u-alice> <b>\n```");
    expect(block).toEqual({ type: "code", text: "**not bold** *nor this* `x` https://a.test <@u-alice> <b>", lang: null });
  });

  it("keeps the indentation and the blank lines", () => {
    const [block] = parseMessage("```\nif (x) {\n\n    y();\n}\n```");
    expect(block).toEqual({ type: "code", text: "if (x) {\n\n    y();\n}", lang: null });
  });

  it("takes a harmless language label and not a line of code as one", () => {
    expect(parseMessage("```c++\nint x;\n```")[0]).toMatchObject({ lang: "c++" });
    expect(parseMessage("```\"><script>\nx\n```")[0]).toMatchObject({ lang: null });
    expect(parseMessage("```a very long first line of code here\nx\n```")[0]).toMatchObject({ lang: null });
  });

  it("reads more than one block, and text between them", () => {
    const blocks = parseMessage("```a```\nmiddle **b**\n```c```");
    expect(blocks.map((b) => b.type)).toEqual(["code", "text", "code"]);
  });

  it("treats a fence with nothing in it as text", () => {
    expect(parseMessage("``````")[0]).toMatchObject({ type: "text" });
  });
});

describe("the rendered message", () => {
  it("draws bold, italic and inline code as elements", () => {
    expect(html("**b** *i* `c`")).toContain("<strong>b</strong>");
    expect(html("**b** *i* `c`")).toContain("<em>i</em>");
    expect(html("**b** *i* `c`")).toContain('<code class="message-inline-code">c</code>');
  });

  it("draws a link that opens in a new tab with rel noopener noreferrer nofollow", () => {
    const out = html("see https://a.test/x?a=1&b=2");
    expect(out).toContain('href="https://a.test/x?a=1&amp;b=2"');
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer nofollow"');
  });

  it("shows raw HTML as text and holds no tag the person typed", () => {
    const out = html('<script>alert(1)</script> <img src=x onerror=alert(1)> <a href="javascript:alert(1)">x</a>');
    expect(out).not.toContain("<script");
    expect(out).not.toContain("<img");
    expect(out).not.toContain("<a ");
    expect(out).toContain("&lt;script&gt;");
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("holds no tag outside the ones the formatting makes, whatever the text (a message full of markup and markers)", () => {
    const out = html('**<b onclick="x">bold</b>** *<i>it</i>* `<u>` ```<svg onload=1>``` https://a.test/"onmouseover="x');
    const tags = [...out.matchAll(/<\/?([a-z0-9]+)/g)].map((m) => m[1]);
    expect(new Set(tags)).toEqual(new Set(["div", "strong", "em", "code", "pre", "a"]));
    expect(out).not.toMatch(/<[^>]*\sonclick=/);
    expect(out).not.toMatch(/<[^>]*\sonload=/);
  });

  it("leaves a javascript: and a data: address as plain text with no link", () => {
    for (const address of ["javascript:alert(1)", "data:text/html;base64,PHNjcmlwdD4=", "[x](javascript:alert(1))"]) {
      const out = html(address);
      expect(out).not.toContain("<a");
      expect(out).not.toContain("href=");
    }
  });

  it("draws a code block as pre with its text unchanged, tags escaped", () => {
    const out = html("```js\nconst a = '**x**' < 3 && <b>;\n```");
    expect(out).toContain('<pre class="message-code-block" data-lang="js">');
    expect(out).toContain("const a = &#x27;**x**&#x27; &lt; 3 &amp;&amp; &lt;b&gt;;");
    expect(out).not.toContain("<strong>");
    expect(out).not.toContain("<b>");
  });

  it("keeps mentions working inside bold and italic, marking the viewer's own", () => {
    const out = html("**hi <@u-alice>** and *<@u-bob>*");
    expect(out).toContain('<strong>hi <span class="mention" data-mention="u-alice">@Alice</span></strong>');
    expect(out).toContain('<em><span class="mention mention-self" data-mention="u-bob">@Bob</span></em>');
  });

  it("shows a removed member in bold as @Deleted user", () => {
    expect(html("**<@u-gone>**")).toContain("@Deleted user");
  });

  it("shows a token inside code as @Name text and never as a mention", () => {
    const out = html("`<@u-alice>` and\n```\n<@u-bob>\n```");
    expect(out).toContain("@Alice");
    expect(out).toContain("@Bob");
    expect(out).not.toContain("data-mention");
    expect(out).not.toContain("&lt;@");
  });

  it("keeps the line breaks of the message as characters for the box to show", () => {
    expect(html("one\ntwo")).toContain("one\ntwo");
  });
});
