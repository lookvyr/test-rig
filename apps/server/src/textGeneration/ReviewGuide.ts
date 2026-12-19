import { IsoDateTime, ModelSelection, type TextGenerationError } from "@t3tools/contracts";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const attention = Schema.Struct({
  kind: Schema.Literals(["tradeoff", "contract", "product", "risk", "accessibility"]),
  note: Schema.String,
});
const excerpt = Schema.Struct({
  path: Schema.String,
  side: Schema.Literals(["new", "old"]),
  start: Schema.Int,
  end: Schema.Int,
  caption: Schema.String,
});
const note = Schema.Struct({
  path: Schema.String,
  line: Schema.Int,
  title: Schema.String,
  body: Schema.String,
});
export const ReviewGuideOutput = Schema.Struct({
  stops: Schema.Array(
    Schema.Struct({
      title: Schema.String,
      summary: Schema.String,
      attention: Schema.NullOr(attention),
      excerpts: Schema.Array(excerpt),
      files: Schema.Array(Schema.Struct({ path: Schema.String, note: Schema.String })),
      notes: Schema.Array(note),
      questions: Schema.Array(Schema.String),
    }),
  ),
});
export const ReviewGuide = Schema.Struct({
  headSha: Schema.String,
  generatedAt: IsoDateTime,
  modelSelection: ModelSelection,
  ...ReviewGuideOutput.fields,
});
export type ReviewGuide = typeof ReviewGuide.Type;
export const ReviewGuideRun = Schema.Union([
  Schema.TaggedStruct("Running", { headSha: Schema.String, startedAt: IsoDateTime }),
  Schema.TaggedStruct("Failed", {
    headSha: Schema.String,
    failedAt: IsoDateTime,
    detail: Schema.String,
  }),
]);
export type ReviewGuideRun = typeof ReviewGuideRun.Type;
export type WriteReviewGuide = (input: {
  readonly cwd: string;
  readonly prompt: string;
  readonly modelSelection: typeof ModelSelection.Type;
}) => Effect.Effect<typeof ReviewGuideOutput.Type, TextGenerationError>;
