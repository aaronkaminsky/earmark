import { expect, test } from "@playwright/test";

// APP_URL in playwright.config.ts. An HTTPS proxy (tailscale serve) forwards over plain HTTP with this Host and Origin.
const host = "earmark.example.ts.net";
const logIn = (origin: string) => ({ headers: { Host: host, Origin: origin }, form: { password: "wrong" } });

test("a form sent through the APP_URL address is accepted; one from anywhere else is refused", async ({ request }) => {
  const ours = await request.post("/login", logIn(`https://${host}`));
  expect(ours.status()).toBe(200);
  expect(await ours.text()).toContain("Wrong password");
  for (const other of ["https://evil.example", "https://other.example.ts.net", `https://${host}.evil.example`]) {
    expect((await request.post("/login", logIn(other))).status(), other).toBe(400);
  }
});

test("logging in through the APP_URL address gives a cookie only HTTPS sends", async ({ request }) => {
  const res = await request.post("/login", { ...logIn(`https://${host}`), form: { password: "e2e-password" }, maxRedirects: 0 });
  expect(res.status()).toBe(302);
  expect(res.headers()["set-cookie"]).toContain("Secure");
});
