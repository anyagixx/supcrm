import type {
  AuthorizationResult,
  IdentityActor,
} from "@sup/domain/identity";

/** Request-local values only. Live clients, transactions, credentials and config secrets never enter AppContext. */
export interface ApiVariables {
  correlationId: string;
  bearerToken?: string;
  csrfToken?: string;
  actor?: IdentityActor;
  authorization?: AuthorizationResult;
  expectedVersion?: bigint;
  idempotencyKey?: string;
  bodyFingerprint?: string;
  validatedJson?: Record<string, unknown>;
}

export type ApiEnv = { Variables: ApiVariables };

export interface ServerLogger {
  readonly info: (message: string) => void;
  readonly warn?: (message: string) => void;
  readonly error?: (message: string) => void;
}
