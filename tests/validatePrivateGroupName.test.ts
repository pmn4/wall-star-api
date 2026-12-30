import { describe, expect, it } from "vitest";

import { validatePrivateGroupName } from "../internal/privacy/validatePrivateGroupName.js";

describe("validatePrivateGroupName", () => {
  it("accepts trimmed names within 20 characters", () => {
    const result = validatePrivateGroupName("  Jamie  ");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.normalized).toBe("Jamie");
    }
  });

  it("rejects zero-width and format characters (Unicode Cf)", () => {
    const zwsp = `Jamie\u200B`;
    expect(validatePrivateGroupName(zwsp).ok).toBe(false);
    expect(validatePrivateGroupName(`a\u200Cb`).ok).toBe(false);
    expect(validatePrivateGroupName(`x\u2060y`).ok).toBe(false);
    expect(validatePrivateGroupName(`\uFEFFPat`).ok).toBe(false);
  });

  it("rejects bidirectional override and embedding controls", () => {
    expect(validatePrivateGroupName(`\u202Eevil`).ok).toBe(false);
    expect(validatePrivateGroupName(`a\u202Al`).ok).toBe(false);
    expect(validatePrivateGroupName(`x\u2066y`).ok).toBe(false);
    expect(validatePrivateGroupName(`m\u200Ex`).ok).toBe(false);
  });

  it("rejects C1 control characters", () => {
    expect(validatePrivateGroupName(`Al\u0081ex`).ok).toBe(false);
  });

  it("rejects mixed Latin with Cyrillic or Greek letters", () => {
    expect(validatePrivateGroupName(`P\u0430t`).ok).toBe(false);
    expect(validatePrivateGroupName(`A\u03B1lex`).ok).toBe(false);
  });

  it("rejects fullwidth at-sign after NFKC normalization", () => {
    expect(validatePrivateGroupName(`kid\uFF20home`).ok).toBe(false);
  });

  it("rejects spaced and obfuscated email shapes", () => {
    expect(validatePrivateGroupName("j o h n @ g m a i l").ok).toBe(false);
    expect(validatePrivateGroupName("john at gmail dot com").ok).toBe(false);
    expect(validatePrivateGroupName("call me@home.com").ok).toBe(false);
  });

  it("rejects spelled-out phone digit runs", () => {
    expect(validatePrivateGroupName("five five five 1234").ok).toBe(false);
    expect(validatePrivateGroupName("555-123-4567").ok).toBe(false);
  });

  it("rejects obfuscated URL and domain strings", () => {
    expect(validatePrivateGroupName("https://x.test").ok).toBe(false);
    expect(validatePrivateGroupName("www dot x dot com").ok).toBe(false);
    expect(validatePrivateGroupName("reachme gmailcom").ok).toBe(false);
    expect(validatePrivateGroupName("bob.l y").ok).toBe(false);
    expect(validatePrivateGroupName("evil.c o").ok).toBe(false);
    expect(validatePrivateGroupName("Mr. bob.l y").ok).toBe(false);
    expect(validatePrivateGroupName("Theo bob.l y").ok).toBe(false);
    expect(validatePrivateGroupName("sam.b e").ok).toBe(false);
    expect(validatePrivateGroupName("b o b . l y").ok).toBe(false);
    expect(validatePrivateGroupName("bob . l y").ok).toBe(false);
    expect(validatePrivateGroupName("bob dot l y").ok).toBe(false);
    expect(validatePrivateGroupName("b o b dot l y").ok).toBe(false);
    expect(validatePrivateGroupName("bob.ly").ok).toBe(false);
    expect(validatePrivateGroupName("sam.be").ok).toBe(false);
    expect(validatePrivateGroupName("joe.in").ok).toBe(false);
    expect(validatePrivateGroupName("me.to").ok).toBe(false);
    expect(validatePrivateGroupName("mr.theo").ok).toBe(false);
    expect(validatePrivateGroupName("theo.io").ok).toBe(false);
    expect(validatePrivateGroupName("sam.co").ok).toBe(false);
    expect(validatePrivateGroupName("Mr. bob.ly").ok).toBe(false);
    expect(validatePrivateGroupName("Dr. x.mr.ly").ok).toBe(false);
    expect(validatePrivateGroupName("a mr. b.ly").ok).toBe(false);
    expect(validatePrivateGroupName("st.ly").ok).toBe(false);
    expect(validatePrivateGroupName("theo dot ly").ok).toBe(false);
    expect(validatePrivateGroupName("john dot com").ok).toBe(false);
    expect(validatePrivateGroupName("sam at gmail").ok).toBe(false);
    expect(validatePrivateGroupName("Theo Dot Io").ok).toBe(false);
    expect(validatePrivateGroupName("Mr. Theo bob.ly").ok).toBe(false);
    expect(validatePrivateGroupName("Mr. evil.c o").ok).toBe(false);
    expect(validatePrivateGroupName("Mr. bobst.ly").ok).toBe(false);
    expect(validatePrivateGroupName("Mr. bob.st.ly").ok).toBe(false);
    expect(validatePrivateGroupName("Mr. evil.st x").ok).toBe(false);
    expect(validatePrivateGroupName("Mr. bob. ly").ok).toBe(false);
    expect(validatePrivateGroupName("t.me kid").ok).toBe(false);
    expect(validatePrivateGroupName("t.me").ok).toBe(false);
    expect(validatePrivateGroupName("x.ai").ok).toBe(false);
    expect(validatePrivateGroupName("t.co").ok).toBe(false);
    expect(validatePrivateGroupName("b.ly").ok).toBe(false);
    expect(validatePrivateGroupName("Mr. t.me").ok).toBe(false);
  });

  it("accepts initials followed by a spaced surname", () => {
    expect(validatePrivateGroupName("J. Rivera").ok).toBe(true);
    expect(validatePrivateGroupName("J.R. Smith").ok).toBe(true);
  });

  it.each([
    "Theo N.",
    "Sam T.",
    "Mr. Theo",
    "Mr Theo",
    "Coach Dan",
    "Dr. Lee",
    "Mrs. Ruiz",
    "Nate Dotson",
    "Atticus Finch",
    "Theo N",
    "Mary-Kate",
    "O'Neil",
  ])("accepts allowed kid display name shape %s", (name) => {
    expect(validatePrivateGroupName(name).ok, name).toBe(true);
  });

  it("rejects Unicode line separator U+2028", () => {
    expect(validatePrivateGroupName(`Ja\u2028mie`).ok).toBe(false);
  });

  it("rejects Unicode paragraph separator U+2029", () => {
    expect(validatePrivateGroupName(`Ja\u2029mie`).ok).toBe(false);
  });

  it("rejects Hangul filler and similar blank-looking characters", () => {
    expect(validatePrivateGroupName("\u3164").ok).toBe(false);
    expect(validatePrivateGroupName("\u115F").ok).toBe(false);
    expect(validatePrivateGroupName("\uFFA0").ok).toBe(false);
    expect(validatePrivateGroupName("\u2800").ok).toBe(false);
  });

  it.each([
    "Jamie",
    "J.R.",
    "Mary-Kate",
    "O'Neil",
    "José",
    "李小龙",
    "Theo 12",
  ])("accepts legitimate display name %s", (name) => {
    const result = validatePrivateGroupName(name);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (result.ok) {
      expect(result.normalized.length).toBeGreaterThanOrEqual(1);
      expect(result.normalized.length).toBeLessThanOrEqual(20);
    }
  });
});
