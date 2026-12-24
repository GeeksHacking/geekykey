import { heartbeatsRequest, type HeartbeatsRequest } from "@geekshacking/handoff";
import schema from "@geekshacking/handoff/json-schema/heartbeats-request.schema.json" with { type: "json" };
import { loginLinks, newLoginTransactionId, type LoginLink } from "@geekshacking/login-link";

if (!schema.required.includes("station_id")) throw new Error("Missing station ID in JSON Schema");
const heartbeat: HeartbeatsRequest = heartbeatsRequest.parse({ station_id: "A" });
if (heartbeat.station_id !== "A") throw new Error("Lost the station ID");

const links = loginLinks("a".repeat(64), "alpha");
const transactionId = newLoginTransactionId();
const { link } = await links.make({ userId: "guest", name: null, transactionId });
const login: LoginLink | null = await links.read(link);
if (login?.jti !== transactionId) throw new Error("Lost the login transaction");
