import type { VercelRequest, VercelResponse } from "@vercel/node";
import { Effect, type Layer } from "effect";
import { AppConfig } from "../lib/config.js";
import { ServiceUnavailableError, type AppConfigError } from "../lib/errors.js";
import {
  AppLiveLayer,
  resolveFeedSelfUrl,
  runVercelHandler,
  type AppServices,
} from "../lib/http.js";
import { R2Storage } from "../lib/r2.js";
import { generateRssFeed } from "../lib/rss.js";

export function createFeedHandler(
  layer: Layer.Layer<AppServices, AppConfigError> = AppLiveLayer,
): (req: VercelRequest, res: VercelResponse) => Promise<VercelResponse> {
  return (req, res) =>
    runVercelHandler(
      req,
      res,
      { route: "/api/feed", methods: ["GET", "HEAD"] },
      Effect.gen(function* () {
        const storage = yield* R2Storage;
        const config = yield* AppConfig;
        const [sermons, meta] = yield* Effect.all(
          [storage.getSermons(), storage.getPodcastMeta()],
          { concurrency: "unbounded" },
        );

        if (!meta) {
          return yield* new ServiceUnavailableError({
            message:
              "Podcast metadata not configured, ensure uploaded podcastMeta.json in the R2 bucket",
          });
        }

        const selfUrl = resolveFeedSelfUrl(req, config.feedSelfUrl);
        const rss = generateRssFeed(sermons, meta, selfUrl);

        res.setHeader("Content-Type", "application/rss+xml; charset=utf-8");
        res.setHeader(
          "Cache-Control",
          "s-maxage=300, stale-while-revalidate=600",
        );
        res.setHeader("Access-Control-Allow-Origin", "*");

        if (req.method === "HEAD") {
          return res.status(200).end();
        }
        return res.status(200).send(rss);
      }),
      layer,
    );
}

const handler = createFeedHandler();
export default handler;
