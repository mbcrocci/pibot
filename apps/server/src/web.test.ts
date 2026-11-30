import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import {
  collectSources,
  fetchPage,
  formatPage,
  htmlToText,
  isBlockedAddress,
  PAGE_CHARS,
  SourceList,
  type WebSearchProvider,
  webExtension,
  withHostedWebSearch,
} from "./web.ts";

let server: Server;
let origin: string;
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === "/page") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        "<html><head><title>Fish &amp; Chips</title><style>p{}</style></head><body>" +
          "<nav><a href='/'>Home</a></nav><h1>Menu</h1><p>Cod &mdash; <b>9</b>&euro;</p>" +
          "<ul><li>Peas</li><li><a href='/sides'>More sides</a></li></ul>" +
          "<script>alert(1)</script></body></html>",
      );
    } else if (req.url === "/moved") {
      res.writeHead(302, { location: "/page" });
      res.end();
    } else if (req.url === "/loop") {
      res.writeHead(302, { location: "/loop" });
      res.end();
    } else if (req.url === "/data.json") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    } else {
      res.writeHead(200, { "content-type": "image/png" });
      res.end("png");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

test("HTML becomes readable text with absolute links", () => {
  const { title, text } = htmlToText(
    "<title>A &amp; B</title><nav>skip</nav><h2>Hello</h2><p>One<br>Two &#39;x&#39;</p>" +
      "<a href='/about'>About <i>us</i></a> <a href='#top'>Top</a><script>no()</script>",
    new URL("https://example.com/dir/page"),
  );
  expect(title).toBe("A & B");
  expect(text).toBe("## Hello\n\nOne\nTwo 'x'\n[About us](https://example.com/about) Top");
});

test("fetching follows redirects and returns the page as text", async () => {
  const page = await fetchPage(`${origin}/moved`, { allowPrivate: true });
  expect(page.url).toBe(`${origin}/page`);
  expect(page.title).toBe("Fish & Chips");
  expect(page.text).toContain("# Menu");
  expect(page.text).toContain("Cod — 9€");
  expect(page.text).toContain(`- [More sides](${origin}/sides)`);
  expect(page.text).not.toContain("alert");
  expect(page.text).not.toContain("Home");
});

test("fetching returns other text as it is and refuses binaries and redirect loops", async () => {
  expect((await fetchPage(`${origin}/data.json`, { allowPrivate: true })).text).toBe('{"ok":true}');
  await expect(fetchPage(`${origin}/image`, { allowPrivate: true })).rejects.toThrow(/image\/png/);
  await expect(fetchPage(`${origin}/loop`, { allowPrivate: true })).rejects.toThrow(
    /redirects too many/,
  );
});

test("fetching refuses this machine, private networks, and other schemes", async () => {
  await expect(fetchPage(`${origin}/page`)).rejects.toThrow(/not on the public internet/);
  await expect(fetchPage("http://localhost:8787/api/me")).rejects.toThrow(
    /not on the public internet/,
  );
  await expect(fetchPage("http://[::1]/")).rejects.toThrow(/not on the public internet/);
  await expect(fetchPage("file:///etc/passwd")).rejects.toThrow(/only http and https/);
  await expect(fetchPage("https://user:pw@example.com/")).rejects.toThrow(/credentials/);
  for (const address of [
    "10.1.2.3",
    "192.168.0.1",
    "169.254.169.254",
    "::ffff:127.0.0.1",
    "fd00::1",
  ]) {
    expect(isBlockedAddress(address)).toBe(true);
  }
  for (const address of ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"]) {
    expect(isBlockedAddress(address)).toBe(false);
  }
});

test("a long page comes in parts", () => {
  const page = {
    url: "https://e.com",
    status: 200,
    contentType: "text/plain",
    title: "",
    text: "a".repeat(PAGE_CHARS + 5),
  };
  expect(formatPage(page, 0)).toContain(
    `5 more characters. Call web_fetch with offset ${PAGE_CHARS}`,
  );
  expect(formatPage(page, PAGE_CHARS)).toBe(
    `URL: https://e.com\nFrom character ${PAGE_CHARS} of ${PAGE_CHARS + 5}.\n\naaaaa`,
  );
});

test("the OpenAI request gains the hosted tool and its citations are collected", () => {
  expect(withHostedWebSearch({ model: "m", tools: [{ type: "function", name: "f" }] })).toEqual({
    model: "m",
    tools: [{ type: "function", name: "f" }, { type: "web_search" }],
  });
  const sources = new SourceList();
  collectSources(
    {
      type: "response.output_item.done",
      item: {
        type: "web_search_call",
        action: { sources: [{ type: "url", url: "https://a.com/x" }] },
      },
    },
    sources,
  );
  collectSources(
    {
      type: "response.output_item.done",
      item: {
        type: "message",
        content: [
          {
            type: "output_text",
            annotations: [
              { type: "url_citation", url: "https://a.com/x", title: "A" },
              { type: "url_citation", url: "https://b.com/?utm_source=openai", title: "B" },
            ],
          },
        ],
      },
    },
    sources,
  );
  expect(sources.list()).toEqual([
    { url: "https://a.com/x", title: "A" },
    { url: "https://b.com/", title: "B" },
  ]);
});

test("web_search answers through the first available provider", async () => {
  const provider = (id: string, available: boolean): WebSearchProvider => ({
    id,
    name: id,
    available: async () => available,
    search: async (query) => ({
      answer: `${id} says ${query}`,
      sources: [{ url: "https://a.com", title: "A" }],
    }),
  });
  const api = { models: {} as Models } as ToolExecutionApi;
  const search = (providers: WebSearchProvider[]) =>
    webExtension({ providers })
      .tools!.find((tool) => tool.name === "web_search")!
      .execute({ query: "hi" }, api, BACKGROUND_CONTEXT);

  expect(await search([provider("off", false), provider("on", true)])).toEqual({
    output: [
      { type: "text", text: "Web search: hi\n\non says hi\n\nSources:\n1. A: https://a.com" },
    ],
  });
  expect(await search([provider("off", false)])).toMatchObject({ isError: true });
});
