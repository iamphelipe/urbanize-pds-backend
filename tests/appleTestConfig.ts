import { generateKeyPairSync } from "node:crypto";

if (process.env.NODE_ENV !== "test") throw new Error("Apple fixtures require NODE_ENV=test");
process.env.APPLE_AUTH_CLIENT_ID = "br.edu.urbanizepds.app";
process.env.APPLE_TEAM_ID = "TESTTEAM01";
process.env.APPLE_KEY_ID = "TESTKEY001";
process.env.APPLE_TOKEN_ENCRYPTION_KEY = "ab".repeat(32);
process.env.APPLE_PRIVATE_KEY = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
