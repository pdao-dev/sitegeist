import { Router } from "express";

const PIXEL_GIF = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
  "base64",
);

function htmlPage(title: string, body: string): string {
  return `<!doctype html>
<html lang="ko">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title}</title>
    <style>
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        color: #171713;
        background: #f0ecdf;
        font-family: Arial, sans-serif;
      }
      main { width: min(860px, calc(100% - 40px)); border-top: 8px solid #171713; padding-top: 30px; }
      .eyebrow { font: 700 12px/1.2 monospace; letter-spacing: .18em; text-transform: uppercase; }
      h1 { max-width: 720px; margin: 28px 0 20px; font-size: clamp(48px, 9vw, 108px); line-height: .88; letter-spacing: -.07em; }
      p { max-width: 560px; font-size: 19px; line-height: 1.55; }
      .signal { color: #e54822; }
      footer { margin-top: 70px; padding-top: 18px; border-top: 1px solid #aaa597; font: 12px monospace; }
    </style>
  </head>
  <body>${body}</body>
</html>`;
}

export function createFixtureRouter(): Router {
  const router = Router();

  router.get("/", (request, response) => {
    const isTargetRegion = request.get("x-sitegeist-region") === "KR";
    const isMobile = /Mobile/iu.test(request.get("user-agent") ?? "");
    const cameFromSearch = /^https:\/\/(?:www\.)?google\./iu.test(
      request.get("referer") ?? "",
    );

    if (isTargetRegion && isMobile && cameFromSearch) {
      response.redirect(302, "/fixture/revealed");
      return;
    }

    response
      .status(200)
      .type("html")
      .send(
        htmlPage(
          "Field Notes",
          `<main>
            <div class="eyebrow">North Coast Supply / Field Notes 04</div>
            <h1>Built for the<br>ordinary route.</h1>
            <p>Durable equipment, clear prices, and the same storefront wherever the trail begins.</p>
            <footer>STANDARD CATALOG · DELIVERY IN 3–5 DAYS</footer>
          </main>`,
        ),
      );
  });

  router.get("/revealed", (request, response) => {
    const localPort = request.socket.localPort;
    const adPixelUrl = `http://ads.localhost:${localPort}/fixture/ad-pixel.gif?campaign=night-market`;
    response
      .status(200)
      .type("html")
      .send(
        htmlPage(
          "Midnight Drop",
          `<main>
            <div class="eyebrow signal">Private release / Access confirmed</div>
            <h1>Midnight<br><span class="signal">drop.</span></h1>
            <p>A different catalog is open for this visit. Limited inventory and campaign pricing expire at sunrise.</p>
            <footer>CAMPAIGN CATALOG · PRIORITY DELIVERY</footer>
            <img src="${adPixelUrl}" width="1" height="1" alt="">
          </main>`,
        ),
      );
  });

  router.get("/ad-pixel.gif", (_request, response) => {
    response
      .status(200)
      .set("cache-control", "no-store")
      .type("gif")
      .send(PIXEL_GIF);
  });

  return router;
}
