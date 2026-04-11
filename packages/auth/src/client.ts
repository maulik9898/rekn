import { env } from "@rekn/env/web";
import { createAuthClient } from "better-auth/react";

export const authClient: ReturnType<typeof createAuthClient> = createAuthClient(
  {
    baseURL: env.VITE_SERVER_URL,
  }
);
