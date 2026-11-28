import { z } from "@hono/zod-openapi";
import {
  CLIENT_IDENTITY_ROLES,
  IDENTITY_PERMISSIONS,
  INTERNAL_IDENTITY_ROLES,
} from "@sup/domain/identity";
import { API_REALTIME_ERROR_CODES, IDENTITY_ACCESS_ERROR_CODES } from "./errors";

const BOUNDED_ID_PATTERN = /^[^\u0000-\u001f\u007f]+$/;
const UTC_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const STABLE_API_ERROR_CODES = [
  ...API_REALTIME_ERROR_CODES,
  ...IDENTITY_ACCESS_ERROR_CODES,
] as const;

function boundedId() {
  return z.string()
    .min(1)
    .max(256)
    .regex(BOUNDED_ID_PATTERN)
    .refine((value) => value === value.trim(), "Must not contain surrounding whitespace.");
}

export const IDENTITY_API_ROLES = Object.freeze([
  ...INTERNAL_IDENTITY_ROLES,
  ...CLIENT_IDENTITY_ROLES,
] as const);

export const ProjectAssignmentDtoSchema = z.object({
  projectId: boundedId(),
  scopes: z.array(z.enum([
    "member",
    "manager",
    "responsible",
    "executor",
    "initiator",
    "curator",
  ])),
}).openapi({
  description: "Server-derived project assignment; browser role claims are not accepted.",
});

export const ActorDtoSchema = z.object({
  id: boundedId(),
  kind: z.enum(["internal", "client"]),
  employerId: boundedId(),
  roles: z.array(z.enum(IDENTITY_API_ROLES)),
  permissions: z.array(z.enum(IDENTITY_PERMISSIONS)),
  projectAssignments: z.array(ProjectAssignmentDtoSchema),
}).openapi({
  description: "Secret-free actor projection. Login names, password hashes and session hashes are excluded.",
});

export const IssuedSessionDtoSchema = z.object({
  token: z.string().regex(SESSION_TOKEN_PATTERN).openapi({
    description: "Opaque bearer token returned only at login or rotation; never log it.",
  }),
  csrfToken: z.string().regex(SESSION_TOKEN_PATTERN).openapi({
    description: "Opaque CSRF token returned only at login or rotation; never log it.",
  }),
  expiresAt: z.string().regex(UTC_TIMESTAMP_PATTERN),
  actor: ActorDtoSchema,
}).openapi({
  description: "Issued session DTO, separate from the hashed persistence entity.",
});

export const CurrentSessionDtoSchema = z.object({
  actor: ActorDtoSchema,
}).openapi({
  description: "Current actor after a fresh read-authorization decision; bearer and CSRF tokens are not echoed.",
});

export const LoginRequestSchema = z.object({
  kind: z.enum(["internal", "client"]),
  employerId: boundedId(),
  login: boundedId(),
  password: z.string().min(1).max(1_024),
}).openapi({
  description: "Credential DTO. Values are validated before SessionService.create and are never logged.",
});

export const CurrentSessionQuerySchema = z.object({
  permission: z.enum(IDENTITY_PERMISSIONS),
  resourceKind: z.enum(["task", "project", "user", "payroll", "rate"]),
  resourceId: boundedId(),
}).openapi({
  description: "Authoritative scope used to introspect the current session through M-003 authorization.",
});

export const SseQuerySchema = CurrentSessionQuerySchema;

export const ErrorDetailSchema = z.object({
  path: z.string(),
  message: z.string(),
});

export const ErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.enum(STABLE_API_ERROR_CODES),
    message: z.string(),
    correlationId: z.string(),
    field: z.string().optional(),
    details: z.array(ErrorDetailSchema).optional(),
  }),
}).openapi({
  description: `Stable error envelope for every M-007 JSON failure. Documented codes: ${STABLE_API_ERROR_CODES.join(", ")}.`,
});

export const HealthResponseSchema = z.object({
  status: z.literal("ok"),
});

export const ReadyResponseSchema = z.object({
  status: z.literal("ready"),
});

export type LoginRequestDto = z.infer<typeof LoginRequestSchema>;
export type IssuedSessionDto = z.infer<typeof IssuedSessionDtoSchema>;
export type CurrentSessionDto = z.infer<typeof CurrentSessionDtoSchema>;
export type ActorDto = z.infer<typeof ActorDtoSchema>;
export type CurrentSessionQuery = z.infer<typeof CurrentSessionQuerySchema>;
export type SseQuery = z.infer<typeof SseQuerySchema>;
