// KaraClone-only router for the dashboard's semantic search (not part of the Karakeep
// client protocol; the official clients keep search.semanticSearchEnabled = false).
import { z } from "zod";
import { protectedProcedure, router } from "../base.js";
import { zBookmarkSchema } from "../../contracts/bookmarks.js";
import { getBookmarksByIds } from "../../bookmarks/service.js";
import { EMBEDDING_MODEL, isSemanticSearchAvailable, semanticQuery } from "../../search/semantic.js";
import { LocalizedError } from "../../i18n/server.js";
import { toContractBookmark } from "./bookmarks.js";

export const semanticSearchRouter = router({
  status: protectedProcedure
    .output(
      z.object({
        available: z.boolean(),
        model: z.string().nullable(),
        /** Bookmarks with a vector from the current model (some may be out of date). */
        indexed: z.number(),
        total: z.number(),
      }),
    )
    .query(async ({ ctx }) => {
      const total = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM bookmarks WHERE user_id = ?")
        .bind(ctx.user.id)
        .first<{ n: number }>();
      if (!isSemanticSearchAvailable(ctx.env)) {
        return { available: false, model: null, indexed: 0, total: total?.n ?? 0 };
      }
      const indexed = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM bookmark_embeddings WHERE user_id = ? AND model = ?")
        .bind(ctx.user.id, EMBEDDING_MODEL)
        .first<{ n: number }>();
      return { available: true, model: EMBEDDING_MODEL, indexed: indexed?.n ?? 0, total: total?.n ?? 0 };
    }),

  query: protectedProcedure
    .input(
      z.object({
        text: z.string().trim().min(1).max(500),
        limit: z.number().int().min(1).max(50).default(20),
      }),
    )
    .output(z.object({ results: z.array(z.object({ bookmark: zBookmarkSchema, score: z.number() })) }))
    .query(async ({ input, ctx }) => {
      if (!isSemanticSearchAvailable(ctx.env)) throw new LocalizedError("server.search.unavailable");
      const matches = await semanticQuery(ctx.env, ctx.user.id, input.text, input.limit);
      const scoreById = new Map(matches.map((m) => [m.id, m.score]));
      // D1 decides what exists: index entries for deleted bookmarks are dropped here.
      const bookmarks = await getBookmarksByIds(ctx.env.DB, ctx.user.id, matches.map((m) => m.id));
      return {
        results: bookmarks.map((bm) => ({ bookmark: toContractBookmark(bm), score: scoreById.get(bm.id) ?? 0 })),
      };
    }),
});
