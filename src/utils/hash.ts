import bcrypt from "bcryptjs";
import {
  BCRYPT_PASSWORD_MAX_BYTES,
  isPasswordWithinBcryptLimit,
} from "../validators/passwordValidator";

const BCRYPT_ROUNDS = 10;

async function hashPassword(password: string) {
  if (!isPasswordWithinBcryptLimit(password)) {
    throw new RangeError(
      `Senha excede o limite seguro de ${BCRYPT_PASSWORD_MAX_BYTES} bytes do bcrypt`,
    );
  }

  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

async function comparePassword(
  password: string,
  hashedPassword: string,
) {
  if (!isPasswordWithinBcryptLimit(password)) {
    return false;
  }

  return bcrypt.compare(password, hashedPassword);
}

export {
  hashPassword,
  comparePassword,
};
