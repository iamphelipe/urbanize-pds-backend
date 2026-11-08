import { z } from "zod";

function checkDigit(digits: string) {
  const sum = Array.from(digits).reduce(
    (total, digit, index) => total + Number(digit) * (digits.length + 1 - index),
    0,
  );
  const remainder = sum % 11;

  return remainder < 2 ? 0 : 11 - remainder;
}

export const cpfSchema = z
  .string({ error: "CPF inválido" })
  .trim()
  .regex(/^\d{11}$/, { error: "CPF inválido", abort: true })
  .refine((cpf) => {
    if (/^(\d)\1{10}$/.test(cpf)) return false;

    const firstDigit = checkDigit(cpf.slice(0, 9));
    const secondDigit = checkDigit(cpf.slice(0, 9) + firstDigit);

    return cpf.slice(9) === `${firstDigit}${secondDigit}`;
  }, "CPF inválido");
