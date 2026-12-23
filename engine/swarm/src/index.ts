import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import subagentsExtension from "./subagents.ts";
import { registerCoordinatorModelPin } from "./runtime/coordinator-model-pin.ts";

export default function combinedExtension(pi: ExtensionAPI) {
	registerCoordinatorModelPin(pi);
	subagentsExtension(pi);
}
