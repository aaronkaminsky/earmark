import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { Spinner } from "../app/components/Spinner";
import { ScanStatus } from "../app/components/ScanStatus";
import { WaitingScans } from "../app/components/WaitingScans";
import { MemoryRouter } from "react-router";

const render = (el: React.ReactElement) => renderToStaticMarkup(el);

test("Spinner is a labelled status element that only spins when motion is allowed", () => {
  const html = render(createElement(Spinner, { label: "Working" }));
  expect(html).toContain('role="status"');
  expect(html).toContain('aria-label="Working"');
  expect(html).toContain("motion-safe:animate-spin");
});

test("ScanStatus shows nothing when idle", () => {
  expect(render(createElement(ScanStatus, { phase: "idle" }))).toBe("");
});

test("ScanStatus while preparing says Preparing photo…", () => {
  const html = render(createElement(ScanStatus, { phase: "preparing" }));
  expect(html).toContain("Preparing photo…");
  expect(html).toContain('role="status"');
  expect(html).not.toContain("Reading the photo");
});

test("ScanStatus while scanning shows both busy strings and not the old note", () => {
  const html = render(createElement(ScanStatus, { phase: "scanning" }));
  expect(html).toContain("Reading the photo and looking up books…");
  expect(html).toContain("This can take up to a minute. You can leave; the result will wait under Scans waiting for review.");
  expect(html).not.toContain("Don&#x27;t leave the page");
  expect(html).not.toContain("Preparing photo");
});

test("WaitingScans shows the date in a time element with a full-date title", () => {
  const html = render(createElement(MemoryRouter, null,
    createElement(WaitingScans, { scans: [{ batchId: 7, createdAt: "2026-12-21 12:00:00", open: 1, titles: ["A"] }] as any })));
  expect(html).toContain("<time");
  expect(html).toContain('dateTime="2026-12-21T12:00:00.000Z"');
  expect(html).toContain('title="');
  expect(html).toMatch(/Dec 2[01]/);
});
