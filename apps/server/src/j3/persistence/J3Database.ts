// oxlint-disable effecttsgo/deterministic-keys -- Pre-existing J3 Phase 1 service; incremental cleanup tracked separately.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as ServerConfig from "../../config.ts";
import { runJ3Migrations } from "./J3Migrations.ts";

export interface J3DatabaseShape {
  readonly sql: SqlClient.SqlClient;
  readonly dbPath: string;
}

export class J3Database extends Context.Service<J3Database, J3DatabaseShape>()(
  "j3/persistence/J3Database",
) {}

const configureAndMigrate = Effect.fn("J3Database.configureAndMigrate")(function* (
  sql: SqlClient.SqlClient,
  isMemory: boolean,
) {
  yield* sql`PRAGMA busy_timeout = 5000;`;
  yield* sql`PRAGMA foreign_keys = ON;`;
  if (!isMemory) {
    yield* sql`PRAGMA journal_mode = WAL;`;
    yield* sql`PRAGMA synchronous = NORMAL;`;
  }
  yield* sql`PRAGMA temp_store = MEMORY;`;
  yield* runJ3Migrations(sql);
});

const makeJ3Layer = (dbPath: string, isMemory: boolean) =>
  Layer.effect(
    J3Database,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* configureAndMigrate(sql, isMemory);
      return { sql, dbPath };
    }),
  ).pipe(Layer.provide(NodeSqliteClient.layer({ filename: dbPath })));

export const layerFile = (dbPath: string) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true });
      return makeJ3Layer(dbPath, false);
    }),
  );

export const layerConfig = Layer.unwrap(
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return layerFile(path.join(stateDir, "j3.sqlite"));
  }),
);

export const layerMemory = makeJ3Layer(":memory:", true);
