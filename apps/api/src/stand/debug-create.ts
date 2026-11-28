import { createDatabaseFoundation, SYSTEM_CLOCK } from "@sup/data/foundation";
import { createPgClientAdapter, createPostgresPool } from "../api/pg";
import { createStandServices } from "./composition";

const pool = createPostgresPool(process.env.DATABASE_URL ?? "");
const client = createPgClientAdapter(pool);
const foundation = createDatabaseFoundation({ client, clock: SYSTEM_CLOCK });
const tenantId = "32ae8e24-6279-5300-8946-2d85253cfc1f";
const composition = createStandServices({ pgClient: client, foundation, tenantId, clock: SYSTEM_CLOCK });
const actor = {
  id: "6b7cb339-8eca-421f-8127-96d849120ff4",
  kind: "internal" as const,
  employerId: tenantId,
  roles: ["manager"],
  permissions: ["task:read", "task:create", "task:update"],
  employeeId: "87fb9f7c-ddfe-44b5-8556-c09205ac92c0",
};
try {
  const result = await composition.services.tasks.tasks.createTask(actor, {
    clientId: "0f72da09-311f-5f4a-8e1c-50e9a780ffbe",
    systemId: "22e2039b-a117-59de-ac88-457b152669be",
    name: "Smoke reference-port task",
    description: "Smoke task created against the seeded client and system.",
    type: "Консультация",
    priority: "Нормальный",
    initiatorId: "c9286b57-38f8-543d-be7e-1a7857becfa7",
    responsibleEmployeeId: "86ee9008-4f61-58d6-9f4b-4bb6529393c0",
    executorEmployeeId: "86ee9008-4f61-58d6-9f4b-4bb6529393c0",
    plannedResponsibleMinutes: "60",
    plannedExecutorMinutes: "60",
    requiredDate: "2026-12-01T00:00:00.000Z",
  } as never);
  console.log("created", result.task.id);
} catch (error) {
  console.error("ERROR", error);
  console.error("CAUSE", (error as { cause?: unknown }).cause);
}
await pool.end();
