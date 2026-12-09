import type { VercelRequest, VercelResponse } from "@vercel/node";
import { Effect, type Layer } from "effect";
import { BadRequestError, type AppConfigError } from "../lib/errors.js";
import {
  AppLiveLayer,
  runVercelHandler,
  type AppServices,
} from "../lib/http.js";
import { R2Storage } from "../lib/r2.js";

const POSITIVE_INT_REGEX = /^[1-9]\d*$/;
const NON_NEGATIVE_INT_REGEX = /^(?:0|[1-9]\d*)$/;
const MAX_PAGE_LIMIT = 100;

function parseIntParam(
  raw: string | Array<string> | undefined,
  name: string,
  pattern: RegExp,
  max?: number,
): Effect.Effect<number | undefined, BadRequestError> {
  if (raw === undefined) {
    return Effect.succeed(undefined);
  }
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string" || !pattern.test(value)) {
    return Effect.fail(
      new BadRequestError({ message: `Invalid ${name} parameter` }),
    );
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || (max !== undefined && parsed > max)) {
    return Effect.fail(
      new BadRequestError({ message: `Invalid ${name} parameter` }),
    );
  }
  return Effect.succeed(parsed);
}

export function createSermonsHandler(
  layer: Layer.Layer<AppServices, AppConfigError> = AppLiveLayer,
): (req: VercelRequest, res: VercelResponse) => Promise<VercelResponse> {
  return (req, res) =>
    runVercelHandler(
      req,
      res,
      { route: "/api/sermons", methods: ["GET"] },
      Effect.gen(function* () {
        const query = req.query ?? {};
        const limit = yield* parseIntParam(
          query.limit,
          "limit",
          POSITIVE_INT_REGEX,
          MAX_PAGE_LIMIT,
        );
        const offset = yield* parseIntParam(
          query.offset,
          "offset",
          NON_NEGATIVE_INT_REGEX,
        );
        const page =
          (yield* parseIntParam(query.page, "page", POSITIVE_INT_REGEX)) ?? 1;

        const storage = yield* R2Storage;
        const allSermons = yield* storage.getSermons();
        const total = allSermons.length;

        const start =
          offset !== undefined
            ? offset
            : limit !== undefined
              ? (page - 1) * limit
              : 0;
        const end = limit !== undefined ? start + limit : total;
        const sermons =
          limit !== undefined || offset !== undefined
            ? allSermons.slice(start, end)
            : allSermons;
        const hasMore = limit !== undefined ? end < total : false;

        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader(
          "Cache-Control",
          "s-maxage=60, stale-while-revalidate=120",
        );
        res.setHeader("Access-Control-Allow-Origin", "*");
        return res.status(200).json({ sermons, total, hasMore });
      }),
      layer,
    );
}

const handler = createSermonsHandler();
export default handler;
