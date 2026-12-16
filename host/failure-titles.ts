// What failed, in the words of a failure's card (web/failure.tsx) and of its push (host/push.ts), which say it the
// same. Both import this file, so it imports types alone. `{provider}` is the failure's provider.
import type { FailureKind } from "./contract.ts";

export const failureTitles: Record<FailureKind, string> = {
  unreachable: "The model could not be reached",
  rate_limit: "Rate limited",
  overloaded: "The model is overloaded",
  server: "The provider had an error",
  refused: "The model refused the request",
  context: "Out of context",
  quota: "Usage limit reached",
  no_key: "Not signed in to {provider}",
  sign_in: "{provider} did not accept the sign-in",
  no_model: "The model is no longer available",
  interrupted: "The reply was cut off",
  other: "The reply failed",
};
