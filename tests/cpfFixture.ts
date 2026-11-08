// Generates checksum-valid numbers for fixtures without consulting any real CPF records.
export function cpfFixture(base: string) {
  if (!/^\d{9}$/.test(base) || /^(\d)\1{8}$/.test(base)) {
    throw new Error("Expected nine non-repeating fixture digits");
  }

  const digit = (value: string, firstWeight: number) => {
    const sum = Array.from(value).reduce(
      (total, char, index) => total + Number(char) * (index + firstWeight),
      0,
    );
    return (sum % 11) % 10;
  };

  const first = `${base}${digit(base, 1)}`;
  return `${first}${digit(first, 0)}`;
}
