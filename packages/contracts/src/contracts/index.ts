import { oc } from "@orpc/contract";

import {
  HealthCheckResponseSchema,
  PrivateDataResponseSchema,
  protectedErrors,
} from "../schemas";

export const contract = {
  healthCheck: oc
    .route({
      method: "GET",
      path: "/health",
      tags: ["System"],
      summary: "Health check",
    })
    .output(HealthCheckResponseSchema),
  privateData: oc
    .route({
      method: "GET",
      path: "/private-data",
      tags: ["User"],
      summary: "Get private user data",
    })
    .errors(protectedErrors)
    .output(PrivateDataResponseSchema),
};

export type Contract = typeof contract;
