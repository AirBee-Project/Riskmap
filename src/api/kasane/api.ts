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

/** 利用可能なデータベースの一覧を取得 */
export function listDatabases(signal?: AbortSignal): Promise<DatabaseInfo[]> {
  return kasaneFetch("/databases", { schema: DatabaseListSchema, signal });
}

/** 選択したデータベースの中にあるテーブル一覧を取得 */
export function listTables(
  dbName: string,
  signal?: AbortSignal,
): Promise<TableInfo[]> {
  return kasaneFetch(`/databases/${encodeURIComponent(dbName)}/tables`, {
    schema: TableListSchema,
    signal,
  });
}

/**
 * 全データベースを走査して、存在するすべてのテーブルを平坦な一覧として返す。
 * 新規レイヤー選択パネルの一覧表示に使う。
 * 権限不足などで一部のDBが読めなくても、読めたDBの分だけ返す。
 */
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

/**
 * 空間IDの範囲を指定してデータを検索
 * kasaneはテーブルに含まれている空間IDリストを返す
 */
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
      //spatial_idsは画面に含まれているタイルをIDに変換したもの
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
