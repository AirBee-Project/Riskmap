import { z } from "zod";

export const TableDataTypeSchema = z.enum([
  "Text",
  "Int",
  "Float",
  "Boolean",
  "Enum",
  "Presence",
]);
export type TableDataType = z.infer<typeof TableDataTypeSchema>;

export const ZoomLevelPolicySchema = z.enum(["Error", "Ignore", "Normalize"]);
export type ZoomLevelPolicy = z.infer<typeof ZoomLevelPolicySchema>;

export const MergePolicyKindSchema = z.enum([
  "overwrite",
  "keepExisting",
  "sum",
  "max",
  "min",
  "average",
  "difference",
]);
export type MergePolicyKind = z.infer<typeof MergePolicyKindSchema>;

export type RangeId = {
  z: number;
  f: [number, number];
  x: [number, number];
  y: [number, number];
  type: "rangeId";
  /** 時間間隔(秒)。API が許すのは 1 / 60 / 3600 / 86400 / 34359738368 のみ */
  i?: number;
  t?: [number, number];
};

export type SpatialIdRequest = RangeId;

// biome-ignore lint/suspicious/noExplicitAny: クエリを手で組み立てられるようにするため
export type QueryNode = any;

export type ExecuteQueryRequest = {
  value_type?: TableDataType | null;
  spatial_ids: SpatialIdRequest[];
  query: QueryNode;
};

export const LoginResponseSchema = z.object({
  token: z.string(),
});

export const DatabaseInfoResponseSchema = z.object({
  name: z.string(),
  description: z.string().nullish(),
});
export type DatabaseInfo = z.infer<typeof DatabaseInfoResponseSchema>;
export const DatabaseListSchema = z.array(DatabaseInfoResponseSchema);

export const TableConstraintsSchema = z.union([
  z.object({
    type: z.literal("Text"),
    min_length: z.number().int().nullish(),
    max_length: z.number().int().nullish(),
  }),
  z.object({
    type: z.literal("Int"),
    min: z.number().nullish(),
    max: z.number().nullish(),
  }),
  z.object({
    type: z.literal("Float"),
    min: z.number().nullish(),
    max: z.number().nullish(),
  }),
  z.object({
    type: z.literal("Enum"),
    choices: z.array(z.string()),
    mapping: z.record(z.string(), z.number().int()).nullish(),
    next_id: z.number().int().nullish(),
  }),
]);
export type TableConstraints = z.infer<typeof TableConstraintsSchema>;

export const TableSummarySchema = z.object({
  name: z.string(),
  data_type: TableDataTypeSchema,
  max_zoom_level: z.number().int(),
  constraints: TableConstraintsSchema.nullish(),
  description: z.string().nullish(),
  is_temporal: z.boolean().nullish(),
});
export type TableInfo = z.infer<typeof TableSummarySchema>;
export const TableListSchema = z.array(TableSummarySchema);

export type TableRef = TableInfo & { database: string };
