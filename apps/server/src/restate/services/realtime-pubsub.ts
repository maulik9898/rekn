import { createPubsubObject } from "@restatedev/pubsub";

import { REALTIME_PUBSUB } from "../../realtime/topics";

export const realtimePubsub = createPubsubObject(REALTIME_PUBSUB.name, {});
