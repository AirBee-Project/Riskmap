import { z } from "zod";

/**
 * Kasane OpenAPI (agent/Rules/openapi.yaml) の components を写した zod スキーマ・型。
 */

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

/** 同一空間に複数の値が集まったときの集約規則 */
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

/** 範囲指定の時空間ID（リクエストで使用） */
export type RangeId = {
  z: number;
  f: [number, number];
  x: [number, number];
  y: [number, number];
  type: "rangeId";
};

/** /query, /data/search に渡す空間ID（今回は範囲指定のみ使用） */
export type SpatialIdRequest = RangeId;

// biome-ignore lint/suspicious/noExplicitAny: クエリを手で組み立てられるようにするため
export type QueryNode = any;

/** /query のリクエストボディ */
export type ExecuteQueryRequest = {
  value_type?: TableDataType | null;
  spatial_ids: SpatialIdRequest[];
  query: QueryNode;
};

const DataGroupSchema = z.object({
  valueRef: z.number().int(),
  spatialIds: z.array(z.any()),
});
export type DataGroup = z.infer<typeof DataGroupSchema>;

export const GetDataResponseSchema = z.object({
  dictionary: z.array(z.unknown()),
  data: z.array(DataGroupSchema),
});
export type GetDataResponse = z.infer<typeof GetDataResponseSchema>;

export const LoginResponseSchema = z.object({
  token: z.string(),
});

export const DatabaseInfoResponseSchema = z.object({
  name: z.string(),
  description: z.string().nullish(),
});
export type DatabaseInfo = z.infer<typeof DatabaseInfoResponseSchema>;
export const DatabaseListSchema = z.array(DatabaseInfoResponseSchema);

/**
 * テーブルの値に対する制約。`type` で種類が決まる判別共用体。
 * Enum の `choices` はカラースケールの初期割り当てに使う。
 */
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

/** テーブル一覧が返す軽量ビュー（TableSummary） */
export const TableSummarySchema = z.object({
  name: z.string(),
  data_type: TableDataTypeSchema,
  max_zoom_level: z.number().int(),
  constraints: TableConstraintsSchema.nullish(),
  description: z.string().nullish(),
});
export type TableInfo = z.infer<typeof TableSummarySchema>;
export const TableListSchema = z.array(TableSummarySchema);

/** レイヤー選択パネルの1行。テーブルにDB名を添えたもの */
export type TableRef = TableInfo & { database: string };
