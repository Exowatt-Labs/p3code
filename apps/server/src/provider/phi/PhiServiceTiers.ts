import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const ServiceTiers = Schema.Array(Schema.Literals(["default", "fast"]));
const decodeServiceTiers = Schema.decodeUnknownOption(ServiceTiers);

/** Older Phi builds omit this field and cannot accept set_service_tier. */
export function phiSupportedServiceTiers(
  model: Record<string, unknown>,
): ReadonlyArray<"default" | "fast"> {
  return Option.getOrElse(decodeServiceTiers(model.serviceTiers), () => []);
}
