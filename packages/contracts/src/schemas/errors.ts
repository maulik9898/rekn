export const commonErrors = {
  UNAUTHORIZED: {
    status: 401,
    message: "Authentication required",
  },
  FORBIDDEN: {
    status: 403,
    message: "You do not have permission to perform this action",
  },
  NOT_FOUND: {
    status: 404,
    message: "Resource not found",
  },
  BAD_REQUEST: {
    status: 400,
    message: "Invalid request",
  },
} as const;

export const protectedErrors = {
  UNAUTHORIZED: commonErrors.UNAUTHORIZED,
  FORBIDDEN: commonErrors.FORBIDDEN,
} as const;

export const mutationErrors = {
  ...protectedErrors,
  NOT_FOUND: commonErrors.NOT_FOUND,
  BAD_REQUEST: commonErrors.BAD_REQUEST,
} as const;
