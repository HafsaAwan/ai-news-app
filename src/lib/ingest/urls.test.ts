import { expect, test } from "vitest";
import { cleanArticleUrl, isPublicAddress, publicHttpUrl } from "./urls";

test.each(["127.0.0.1", "10.4.3.2", "169.254.169.254", "100.64.0.1", "192.0.2.1",
  "198.18.0.1", "224.1.2.3", "::", "::1", "fe80::1", "fd00::1", "::ffff:127.0.0.1",
  "2001:db8::1", "2002::1", "3fff::1", "64:ff9b::7f00:1"])("blocks special IP %s", (address) => {
  expect(isPublicAddress(address)).toBe(false);
});

test("accepts ordinary public IPs and rejects unsafe URL syntax", () => {
  expect(isPublicAddress("1.1.1.1")).toBe(true);
  expect(isPublicAddress("2606:4700::1111")).toBe(true);
  for (const url of ["https://localhost./", "https://home.local/", "http://2130706433/",
    "http://[::1]/", "file:///local", "https://user:pass@example.com/", "https://example.com:9000/"]) {
    expect(() => publicHttpUrl(url)).toThrow();
  }
});

test("removes known tracking keys while preserving legitimate query bytes and order", () => {
  const base = new URL("https://example.com/news/");
  const link = cleanArticleUrl("../story?Edition=UK&id=007&UTM_SOURCE=rss&sig=a%2fb~&id=008#intro", base);
  expect(link?.canonicalUrl).toBe("https://example.com/story?Edition=UK&id=007&sig=a%2fb~&id=008");
  expect(link?.url).toBe(link?.canonicalUrl);
  expect(cleanArticleUrl("", base)).toBeNull();
  expect(cleanArticleUrl("javascript:alert(1)", base)).toBeNull();
});
