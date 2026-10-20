export const CITIZEN_MINIMUM_AGE = 18;

export const CITIZEN_MINIMUM_AGE_MESSAGE =
  "É necessário ter pelo menos 18 anos para criar uma conta.";

export function parseDateOnlyToUtc(value: string) {
  return new Date(`${value}T00:00:00.000Z`);
}

export function isAtLeastCitizenMinimumAge(
  birthDate: Date,
  referenceDate = new Date(),
) {
  if (
    Number.isNaN(birthDate.getTime()) ||
    Number.isNaN(referenceDate.getTime())
  ) {
    return false;
  }

  let age = referenceDate.getUTCFullYear() - birthDate.getUTCFullYear();

  const hasNotHadBirthdayThisYear =
    referenceDate.getUTCMonth() < birthDate.getUTCMonth() ||
    (referenceDate.getUTCMonth() === birthDate.getUTCMonth() &&
      referenceDate.getUTCDate() < birthDate.getUTCDate());

  if (hasNotHadBirthdayThisYear) {
    age -= 1;
  }

  return age >= CITIZEN_MINIMUM_AGE;
}
