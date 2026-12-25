// The rules behind pictures, descriptions and topics that need no route: the limits, the type check, the cleaning of
// free text, the two schemas, the migration that adds the columns and the shape of the stylesheet that keeps a phone's bar
// in one piece.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHANNEL_TOPIC_MAX, isPictureId, isPictureType, MAX_PICTURE_BYTES, pictureUrl, SERVER_DESCRIPTION_MAX } from "@/lib/pictures";
import { characterCount, cleanPlainText, isBlankText } from "@/lib/validations/plain-text";
import { updateServerSchema } from "@/lib/validations/server";
import { updateChannelSchema } from "@/lib/validations/channel";
import { sniffType } from "@/lib/file-type";
import { dictionary, translateError } from "@/i18n/dictionary";
import { pixels } from "./compiled-css";

describe("the limits", () => {
  it("are 2 MB, 240 characters and 120 characters", () => {
    expect(MAX_PICTURE_BYTES).toBe(2 * 1024 * 1024);
    expect(SERVER_DESCRIPTION_MAX).toBe(240);
    expect(CHANNEL_TOPIC_MAX).toBe(120);
  });

  it("accept exactly the four inline image types, and no markup type", () => {
    for (const type of ["image/png", "image/jpeg", "image/gif", "image/webp"]) expect(isPictureType(type)).toBe(true);
    for (const type of ["image/svg+xml", "text/html", "application/pdf", "application/octet-stream", "image/x-icon", ""]) expect(isPictureType(type)).toBe(false);
  });

  it("take an SVG that claims to be anything for what it is, so it is refused", () => {
    expect(isPictureType(sniffType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')))).toBe(false);
    expect(isPictureType(sniffType(new TextEncoder().encode("<html><script>1</script></html>")))).toBe(false);
  });

  it("build the address of a picture from its id only, and take only ids that are UUIDs", () => {
    expect(pictureUrl("11111111-1111-4111-8111-111111111111")).toBe("/api/pictures/11111111-1111-4111-8111-111111111111");
    expect(isPictureId("11111111-1111-4111-8111-111111111111")).toBe(true);
    for (const id of ["", "../x", "11111111-1111-4111-8111-11111111111", "a/b", "11111111-1111-4111-8111-111111111111/../x"]) expect(isPictureId(id)).toBe(false);
  });
});

describe("cleanPlainText", () => {
  it("trims, joins lines and collapses runs of space", () => {
    expect(cleanPlainText("  a \n\n b\t\tc  ")).toBe("a b c");
  });

  it("replaces control characters, direction marks and zero-width characters", () => {
    expect(cleanPlainText("a\u0000b\u0007c‮d⁦e​f﻿g h")).toBe("a b c d e f g h");
  });

  describe("an emoji sequence", () => {
    const family = "\u{1F468}\u200d\u{1F469}\u200d\u{1F467}";
    const rainbowFlag = "\u{1F3F3}\uFE0F\u200d\u{1F308}";
    const heartOnFire = "\u2764\uFE0F\u200d\u{1F525}";
    const skinTone = "\u{1F44D}\u{1F3FD}";
    const womanTechnologist = "\u{1F469}\u{1F3FD}\u200d\u{1F4BB}";
    const flagWithSelector = "\u{1F3F4}\uFE0F";

    it.each([family, rainbowFlag, heartOnFire, skinTone, womanTechnologist, flagWithSelector])("keeps its joiners and variation selectors: %s", (sequence) => {
      expect(cleanPlainText(sequence)).toBe(sequence);
      expect(cleanPlainText(`  my ${sequence} crew `)).toBe(`my ${sequence} crew`);
      expect(characterCount(cleanPlainText(sequence))).toBe(characterCount(sequence));
    });

    it("keeps a joiner between letters of a script that needs it", () => {
      expect(cleanPlainText("\u0915\u094d\u200d\u0937")).toBe("\u0915\u094d\u200d\u0937");
    });

    it("still replaces a joiner at an end, next to a space, a line break, a control or another invisible character, or doubled", () => {
      expect(cleanPlainText("\u200dabc")).toBe("abc");
      expect(cleanPlainText("abc\u200d")).toBe("abc");
      expect(cleanPlainText("a \u200d b")).toBe("a b");
      expect(cleanPlainText("a\n\u200db")).toBe("a b");
      expect(cleanPlainText("a\u0007\u200db")).toBe("a b");
      expect(cleanPlainText("a\u200d\u200db")).toBe("a b");
      expect(cleanPlainText("a\u200b\u200db")).toBe("a b");
      expect(cleanPlainText("a\u200d\u202eb")).toBe("a b");
      expect(cleanPlainText("\u{1F468}\u200d")).toBe("\u{1F468}");
    });

    it("still replaces the other zero-width characters, even inside a sequence", () => {
      expect(cleanPlainText("\u{1F468}\u200b\u{1F469}")).toBe("\u{1F468} \u{1F469}");
      expect(cleanPlainText("\u{1F468}\u200c\u{1F469}")).toBe("\u{1F468} \u{1F469}");
      expect(cleanPlainText("\u{1F468}\u2060\u{1F469}")).toBe("\u{1F468} \u{1F469}");
      expect(cleanPlainText("\u{1F468}\u200e\u{1F469}")).toBe("\u{1F468} \u{1F469}");
    });

    it("still replaces the direction overrides, isolates, controls and the byte order mark next to a sequence", () => {
      expect(cleanPlainText(`a\u202e${family}\u2066b\ufeffc\u0000d`)).toBe(`a ${family} b c d`);
    });
  });

  it("leaves markup, quotes and letters of every language as they are", () => {
    expect(cleanPlainText('<a href="x">å ä ö 日本 😀</a>')).toBe('<a href="x">å ä ö 日本 😀</a>');
  });

  it("puts a combining letter in its composed form, so a count is the same wherever the text was typed", () => {
    expect(cleanPlainText("å")).toBe("å");
  });

  it("counts a text of nothing but invisible characters, joiners and joined spaces as blank, and a sequence as not", () => {
    expect(isBlankText("\u200d")).toBe(true);
    expect(isBlankText("\u200d \u200d\u200b\u2060\ufeff")).toBe(true);
    expect(isBlankText(cleanPlainText("\u200d\u200d\u200d"))).toBe(true);
    expect(isBlankText("\u{1F468}\u200d\u{1F469}")).toBe(false);
  });

  it("counts characters, an emoji as one", () => {
    expect(characterCount("😀😀")).toBe(2);
    expect(characterCount("å")).toBe(1);
  });
});

describe("the schemas", () => {
  it("make an empty description or topic null, which clears it", () => {
    expect(updateServerSchema.parse({ description: "  " })).toEqual({ description: null });
    expect(updateChannelSchema.parse({ topic: "" })).toEqual({ topic: null });
  });

  it("measure the cleaned text, so white space cannot push a text over or under the limit", () => {
    expect(updateServerSchema.safeParse({ description: `${" ".repeat(500)}${"x".repeat(240)}${"\n".repeat(500)}` }).success).toBe(true);
    expect(updateChannelSchema.safeParse({ topic: "x".repeat(120) }).success).toBe(true);
    expect(updateChannelSchema.safeParse({ topic: "x".repeat(121) }).success).toBe(false);
  });

  it("name what they refuse, and the Swedish words for it exist", () => {
    const description = updateServerSchema.safeParse({ description: "x".repeat(241) });
    const topic = updateChannelSchema.safeParse({ topic: "x".repeat(121) });
    expect(description.success ? "" : description.error.issues[0].message).toBe("Description must be 240 characters or less");
    expect(topic.success ? "" : topic.error.issues[0].message).toBe("Topic must be 120 characters or less");
    for (const message of [
      "Description must be 240 characters or less",
      "Topic must be 120 characters or less",
      "The picture is larger than 2 MB",
      "The picture must be a png, jpeg, gif or webp image",
      "The picture is empty",
      "Forbidden: Only the server owner can set a channel topic",
    ]) {
      expect(translateError("sv", message)).not.toBe(message);
      expect(translateError("en", message)).toBe(message);
    }
  });
});

describe("the texts of the screens", () => {
  it("are written in both languages, with Swedish that is Swedish", () => {
    expect(dictionary.sv.pictures.hint).toBe("PNG, JPEG, GIF eller WebP, högst 2 MB.");
    expect(dictionary.sv.channels.setTopic).toBe("Ange ämne");
    expect(dictionary.sv.serverSettings.descriptionCount(3, 240)).toBe("3 av 240 tecken");
    expect(dictionary.en.serverSettings.descriptionCount(3, 240)).toBe("3 of 240 characters");
    expect(dictionary.sv.header.profile("Alice")).toContain("Alice");
  });
});

describe("the migration", () => {
  const migrations = join(__dirname, "../../prisma/migrations");
  const name = readdirSync(migrations).find((entry) => entry.endsWith("_add_profile_pictures"))!;
  const sql = readFileSync(join(migrations, name, "migration.sql"), "utf8");
  const statements = sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  const schema = readFileSync(join(__dirname, "../../prisma/schema.prisma"), "utf8");
  const model = (modelName: string) => schema.match(new RegExp(`model ${modelName} \\{[\\s\\S]*?\\n\\}`))![0];

  it("comes after the moderation migration", () => {
    const names = readdirSync(migrations).filter((entry) => /^\d{14}_/.test(entry)).sort();
    expect(names.indexOf(name)).toBeGreaterThan(names.indexOf(names.find((entry) => entry.endsWith("_add_moderation"))!));
  });

  it("only adds nullable columns and two unique indexes, so it can run before the container swap", () => {
    expect(statements).not.toMatch(/^\s*(DROP|TRUNCATE|DELETE FROM|UPDATE|INSERT)\b/im);
    expect(statements).not.toMatch(/CREATE TABLE/);
    expect(statements.replace(/IS NOT NULL/g, "")).not.toMatch(/NOT NULL|DEFAULT/);
    const altered = [...statements.matchAll(/ALTER TABLE "(\w+)"/g)].map((match) => match[1]);
    expect(new Set(altered)).toEqual(new Set(["User", "Server", "Channel"]));
    expect(statements.match(/CREATE UNIQUE INDEX/g)).toHaveLength(2);
    expect(statements).not.toMatch(/^\s*(BEGIN|COMMIT);/im);
  });

  it("backs the limits with checks of its own: the type, 2 MB, 240 and 120 characters", () => {
    expect(statements).toContain("2097152");
    expect(statements).toContain("'image/png', 'image/jpeg', 'image/gif', 'image/webp'");
    expect(statements).toMatch(/char_length\("description"\) <= 240/);
    expect(statements).toMatch(/char_length\("topic"\) <= 120/);
  });

  it("makes a half-set picture fail its check: the set branch names every column IS NOT NULL", () => {
    // A CHECK that evaluates to NULL passes, so an id with a NULL type or size needs a branch that is false
    for (const [id, type, size] of [["avatarId", "avatarType", "avatarSize"], ["iconId", "iconType", "iconSize"]]) {
      expect(statements).toContain(`"${id}" IS NOT NULL AND "${type}" IS NOT NULL AND "${size}" IS NOT NULL`);
    }
  });

  it("matches the schema column for column", () => {
    for (const column of ["avatarId", "avatarType", "avatarSize"]) {
      expect(model("User")).toMatch(new RegExp(`${column}\\s+\\S+\\?`));
      expect(statements).toContain(`"${column}"`);
    }
    for (const column of ["description", "iconId", "iconType", "iconSize"]) {
      expect(model("Server")).toMatch(new RegExp(`${column}\\s+\\S+\\?`));
      expect(statements).toContain(`"${column}"`);
    }
    expect(model("Channel")).toMatch(/topic\s+String\?/);
    expect(model("User")).toMatch(/avatarId\s+String\?\s+@unique/);
    expect(model("Server")).toMatch(/iconId\s+String\?\s+@unique/);
  });
});

describe("the stylesheet", () => {
  const scss = readFileSync(join(__dirname, "../styles/theme.scss"), "utf8");

  it("keeps a picture inside its circle and gives the circle one size whether a picture has loaded or not", () => {
    expect(scss).toMatch(/\.avatar-image \{[^}]*object-fit: cover/);
    expect(scss).toMatch(/\.avatar \{\s*flex-shrink: 0;\s*overflow: hidden;/);
  });

  it("puts a channel's topic on one line with an ellipsis, under the name on a phone", () => {
    expect(scss).toMatch(/\.chat-channel-topic \{[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap/);
    expect(scss).toMatch(/\.has-panels \.chat-channel-bar \.chat-channel-heading \{\s*flex-direction: column/);
  });

  it("sizes the topic by its own line in the phone's column, since a flex basis of 0 collapses it to no height", () => {
    expect(scss).toMatch(/\.chat-channel-topic \{\s*flex: 1 1 0;/);
    expect(scss).toMatch(/\.has-panels \.chat-channel-topic \{\s*flex: none;/);
  });

  it("keeps the fields of the new forms at 16 px and their buttons at 44 px on a phone", () => {
    for (const field of [".server-description-input", ".server-name-input"]) {
      expect(pixels(field, "min-height"), field).toBe(44);
      expect(pixels(field, "font-size"), field).toBe(16);
    }
    for (const form of [".picture-control", ".server-identity", ".server-rename", ".server-transfer", ".server-danger"]) {
      expect(pixels(`${form} .btn`, "min-height"), form).toBe(44);
    }
  });
});
