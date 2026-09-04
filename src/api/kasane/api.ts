import type { TableSummary } from "@airbee-project/kasane-client";
import { getKasaneClient } from "./client";
import type { DatabaseInfo, TableDataType, TableInfo, TableRef } from "./types";

/**
 * protobuf の TableDataType enum 値を RiskMap の TableDataType 文字列に変換する。
 * 1: TEXT, 2: INT, 3: BOOLEAN, 4: ENUM, 5: PRESENCE
 */
function protoDataTypeToRiskMap(type: number): TableDataType {
  switch (type) {
    case 2:
      return "Int";
    case 3:
      return "Boolean";
    case 4:
      return "Enum";
    case 5:
      return "Presence";
    default:
      return "Text";
  }
}

function extractConstraints(
  constraints: TableSummary["constraints"],
): TableInfo["constraints"] {
  if (!constraints?.kind) return null;

  if (constraints.kind.case === "text") {
    const textVal = constraints.kind.value;
    return {
      type: "Text",
      min_length:
        textVal.minLength !== undefined ? Number(textVal.minLength) : null,
      max_length:
        textVal.maxLength !== undefined ? Number(textVal.maxLength) : null,
    };
  }

  if (constraints.kind.case === "int") {
    const intVal = constraints.kind.value;
    return {
      type: "Int",
      min: intVal.min !== undefined ? Number(intVal.min) : null,
      max: intVal.max !== undefined ? Number(intVal.max) : null,
    };
  }

  if (constraints.kind.case === "enumConstraint") {
    return {
      type: "Enum",
      choices: constraints.kind.value.choices,
    };
  }

  return null;
}

export async function listDatabases(
  _signal?: AbortSignal,
): Promise<DatabaseInfo[]> {
  const client = await getKasaneClient();
  const dbs = await client.listDatabases();
  return dbs.map((db) => ({
    name: db.name,
    description: db.description || null,
  }));
}

export async function listTables(
  dbName: string,
  _signal?: AbortSignal,
): Promise<TableInfo[]> {
  const client = await getKasaneClient();
  const summaries = await client.database(dbName).listTables();
  return summaries.map((t) => ({
    name: t.name,
    data_type: protoDataTypeToRiskMap(t.dataType),
    max_zoom_level: t.maxZoomLevel,
    description: t.description || null,
    is_temporal: t.isTemporal,
    constraints: extractConstraints(t.constraints),
  }));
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
