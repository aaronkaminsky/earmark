import { expect, test } from "vitest";
import { allowedOriginHosts } from "../app/lib/app-url";

test("no address set allows no extra origin", () => {
  expect(allowedOriginHosts(undefined)).toEqual([]);
  expect(allowedOriginHosts("  ")).toEqual([]);
});

test("an https address allows exactly its host, with its port when it has one", () => {
  expect(allowedOriginHosts("https://Earmark.tail1234.ts.net/")).toEqual(["earmark.tail1234.ts.net"]);
  expect(allowedOriginHosts(" https://earmark.tail1234.ts.net:8443 ")).toEqual(["earmark.tail1234.ts.net:8443"]);
});

test("anything but one https address is refused, so a typo can't open the check or silently do nothing", () => {
  // React Router reads * in an allowed origin as a wildcard.
  for (const bad of ["https://*.ts.net", "https://**", "http://earmark.ts.net", "earmark.tail1234.ts.net", "https://a.ts.net,https://b.ts.net", "https://a.ts.net/path"]) {
    expect(() => allowedOriginHosts(bad), bad).toThrow(/APP_URL/);
  }
});
