import { kasaneFetch } from "./client";
import {
  type DatabaseInfo,
  DatabaseListSchema,
  type ExecuteQueryRequest,
  type GetDataResponse,
  GetDataResponseSchema,
  type QueryNode,
  type SpatialIdRequest,
  type TableDataType,
  type TableInfo,
  TableListSchema,
  type TableRef,
  type ZoomLevelPolicy,
} from "./types";

export function listDatabases(signal?: AbortSignal): Promise<DatabaseInfo[]> {
  return kasaneFetch("/databases", { schema: DatabaseListSchema, signal });
}

export function listTables(
  dbName: string,
  signal?: AbortSignal,
): Promise<TableInfo[]> {
  return kasaneFetch(`/databases/${encodeURIComponent(dbName)}/tables`, {
    schema: TableListSchema,
    signal,
  });
}

export async function listAllTables(signal?: AbortSignal): Promise<TableRef[]> {
  const databases = await listDatabases(signal);
  const perDb = await Promise.all(
    databases.map(async (db) => {
      try {
        const tables = await listTables(db.name, signal);
        return tables.map((table) => ({ ...table, database: db.name }));
      } catch (e) {
        if ((e as Error).name === "AbortError") throw e;
        console.warn(`テーブル一覧の取得に失敗しました: ${db.name}`, e);
        return [];
      }
    }),
  );
  return perDb.flat();
}

export async function searchData(
  dbName: string,
  tableName: string,
  spatialIds: SpatialIdRequest[],
  zoomLevelPolicy: ZoomLevelPolicy = "Ignore",
  signal?: AbortSignal,
): Promise<GetDataResponse> {
  const res = await kasaneFetch(
    `/databases/${encodeURIComponent(dbName)}/tables/${encodeURIComponent(
      tableName,
    )}/data/search?format=rangeId`,
    {
      method: "POST",
      body: { spatial_ids: spatialIds, zoom_level_policy: zoomLevelPolicy },
      schema: GetDataResponseSchema,
      signal,
    },
  );
  return res;
}

export async function executeQuery(
  query: QueryNode,
  spatialIds: SpatialIdRequest[],
  valueType?: TableDataType,
  signal?: AbortSignal,
): Promise<GetDataResponse> {
  return kasaneFetch("/query?format=rangeId", {
    method: "POST",
    body: {
      spatial_ids: spatialIds,
      query,
      value_type: valueType ?? null,
    } as ExecuteQueryRequest,
    schema: GetDataResponseSchema,
    signal,
  });
}
