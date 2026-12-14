import { describe, expect, it } from "vitest";
import { createMessageSchema } from "@/lib/validations/message";
import { createDirectMessageSchema } from "@/lib/validations/direct";
import { attachmentIdsSchema, hasContentOrFiles } from "@/lib/validations/attachment";

const id = () => crypto.randomUUID();
const base = () => ({ clientId: id(), content: "Hej", sentAt: new Date().toISOString(), sequence: 1 });

describe.each([
  ["a channel message", createMessageSchema],
  ["a direct message", createDirectMessageSchema],
])("%s", (_label, schema) => {
  it("takes text with no files, as before", () => {
    expect(schema.safeParse(base()).success).toBe(true);
  });

  it("takes files with no text", () => {
    expect(schema.safeParse({ ...base(), content: "", attachmentIds: [id()] }).success).toBe(true);
    expect(schema.safeParse({ ...base(), content: "   ", attachmentIds: [id()] }).success).toBe(true);
  });

  it("takes text and files together", () => {
    const result = schema.safeParse({ ...base(), attachmentIds: [id(), id()] });
    expect(result.success).toBe(true);
  });

  it("refuses neither text nor files, with the message it always had", () => {
    for (const input of [{ ...base(), content: "" }, { ...base(), content: "  " }, { ...base(), content: "", attachmentIds: [] }]) {
      const result = schema.safeParse(input);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error.issues[0].message).toBe("Message cannot be empty");
    }
  });

  it("takes five files and refuses six", () => {
    expect(schema.safeParse({ ...base(), attachmentIds: Array.from({ length: 5 }, id) }).success).toBe(true);
    const six = schema.safeParse({ ...base(), attachmentIds: Array.from({ length: 6 }, id) });
    expect(six.success).toBe(false);
    if (!six.success) expect(six.error.issues[0].message).toBe("A message holds at most 5 files");
  });

  it("refuses an id that is not a UUID, so nothing else reaches a query or a path", () => {
    for (const bad of ["x", "../../etc/passwd", "", "1", "0b6f2f0e-8c1d-4c55-9a53-1f5a1d2f7a1"]) {
      const result = schema.safeParse({ ...base(), attachmentIds: [bad] });
      expect(result.success, bad).toBe(false);
    }
    expect(schema.safeParse({ ...base(), attachmentIds: "0b6f2f0e-8c1d-4c55-9a53-1f5a1d2f7a10" }).success).toBe(false);
  });

  it("still caps the text at 2000 characters", () => {
    expect(schema.safeParse({ ...base(), content: "a".repeat(2001), attachmentIds: [id()] }).success).toBe(false);
  });
});

describe("attachmentIdsSchema and hasContentOrFiles", () => {
  it("is optional", () => {
    expect(attachmentIdsSchema.safeParse(undefined).success).toBe(true);
  });

  it("asks for text or a file", () => {
    expect(hasContentOrFiles({ content: "" })).toBe(false);
    expect(hasContentOrFiles({ content: "", attachmentIds: [] })).toBe(false);
    expect(hasContentOrFiles({ content: "a" })).toBe(true);
    expect(hasContentOrFiles({ content: "", attachmentIds: [id()] })).toBe(true);
  });
});
