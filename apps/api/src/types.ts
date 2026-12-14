import type { Sql } from "@jobpilot/db";
import type { Principal } from "./auth";
import type { Env } from "./env";

export interface Queue {
  send(name: string, data: object, opts?: { singletonKey?: string; startAfter?: number }): Promise<void>;
}

export interface Deps {
  sql: Sql;
  env: Env;
  queue: Queue;
}

export type AppEnv = {
  Variables: Deps & {
    principal: Principal | null;
    isService: boolean;
  };
};
