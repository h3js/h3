import type { H3Core } from "../../h3.ts";

export function isH3(input: unknown): input is H3Core {
  return (
    typeof input === "object" &&
    input !== null &&
    "handler" in input &&
    (input.constructor as Partial<Pick<typeof H3Core, "~h3">> | undefined)?.["~h3"] === true &&
    typeof (input as H3Core).handler === "function"
  );
}
