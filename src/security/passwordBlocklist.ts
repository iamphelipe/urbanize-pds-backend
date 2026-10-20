import {
  blockedPasswordValues,
  passwordBlocklistSourceMetadata,
} from "./passwordBlocklistData";

export const passwordBlocklistMetadata = passwordBlocklistSourceMetadata;
export const passwordBlocklistSize = blockedPasswordValues.length;

export function normalizePasswordForBlocklist(password: string) {
  return password.normalize("NFKC").toLocaleLowerCase("pt-BR");
}

const normalizedBlockedPasswords = new Set(
  blockedPasswordValues.map(normalizePasswordForBlocklist),
);

export function isPasswordInBlocklist(password: string) {
  return normalizedBlockedPasswords.has(
    normalizePasswordForBlocklist(password),
  );
}
