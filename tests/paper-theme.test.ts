import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { Badge } from "../app/components/Badge";
import { Button } from "../app/components/Button";
import { Card } from "../app/components/Card";
import { PageHeader } from "../app/components/PageHeader";

const css = readFileSync(new URL("../app/app.css", import.meta.url), "utf8");

test("app.css remaps gray and orange to the Paper values and defines the serif stack", () => {
  expect(css).toContain("--color-gray-50: #fbf9f6");
  expect(css).toContain("--color-gray-950: #151210");
  expect(css).toContain("--color-orange-600: #b45309");
  expect(css).toContain('--font-serif: "Iowan Old Style"');
  for (const ramp of ["gray", "orange"]) {
    const steps = css.match(new RegExp(`--color-${ramp}-(50|[1-9]00|950):`, "g")) ?? [];
    expect(new Set(steps).size).toBe(11);
  }
});

test("PageHeader's title is a serif h1", () => {
  const html = renderToStaticMarkup(createElement(PageHeader, { title: "Series" }));
  expect(html).toMatch(/<h1 class="[^"]*\bfont-serif\b[^"]*">Series<\/h1>/);
});

test("secondary buttons are outlined and primary buttons stay filled", () => {
  const secondary = renderToStaticMarkup(createElement(Button, { variant: "secondary" }, "Go"));
  expect(secondary).toMatch(/\bborder\b/);
  expect(secondary).toContain("border-gray-200");
  expect(secondary).not.toContain("bg-gray-100");
  const primary = renderToStaticMarkup(createElement(Button, null, "Go"));
  expect(primary).toContain("bg-orange-600");
});

test("Card uses a hairline border instead of a shadow", () => {
  const html = renderToStaticMarkup(createElement(Card, null, "x"));
  expect(html).toContain("border-gray-200");
  expect(html).not.toContain("shadow-card");
});

test("Badge has no slate tones", () => {
  for (const tone of ["want_to_read", "seen", "archived"]) {
    const html = renderToStaticMarkup(createElement(Badge, { tone, children: "x" }));
    expect(html).not.toContain("slate-");
    expect(html).toContain("bg-gray-100");
  }
});
