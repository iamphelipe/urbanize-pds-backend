import assert from "node:assert/strict";
import test from "node:test";

import { citizenAddressSchema } from "../src/validators/citizenAddressValidator";

const validAddress = {
  street: "Rua de Teste",
  noNumber: true,
  district: "Centro",
  city: "Palmas",
  state: "TO",
};

test("accepts valid coordinate boundaries and numeric strings", () => {
  const minimum = citizenAddressSchema.safeParse({
    ...validAddress,
    latitude: "-90",
    longitude: "-180",
  });
  const maximum = citizenAddressSchema.safeParse({
    ...validAddress,
    latitude: 90,
    longitude: 180,
  });
  const zero = citizenAddressSchema.safeParse({
    ...validAddress,
    latitude: 0,
    longitude: 0,
  });

  assert.equal(minimum.success, true);
  assert.equal(maximum.success, true);
  assert.equal(zero.success, true);

  if (minimum.success) {
    assert.equal(minimum.data.latitude, -90);
    assert.equal(minimum.data.longitude, -180);
  }
});

test("rejects coordinates outside geographic ranges", () => {
  const invalidCoordinates = [
    { latitude: -90.0001, longitude: 0 },
    { latitude: 90.0001, longitude: 0 },
    { latitude: 0, longitude: -180.0001 },
    { latitude: 0, longitude: 180.0001 },
  ];

  for (const coordinates of invalidCoordinates) {
    assert.equal(
      citizenAddressSchema.safeParse({
        ...validAddress,
        ...coordinates,
      }).success,
      false,
    );
  }
});

test("rejects non-finite and non-numeric coordinate values", () => {
  const invalidValues = [
    NaN,
    Infinity,
    -Infinity,
    "",
    "   ",
    "not-a-number",
    null,
    true,
    false,
    [],
    {},
  ];

  for (const value of invalidValues) {
    assert.equal(
      citizenAddressSchema.safeParse({
        ...validAddress,
        latitude: value,
        longitude: 0,
      }).success,
      false,
    );
  }
});

test("requires latitude and longitude to be provided together", () => {
  const latitudeOnly = citizenAddressSchema.safeParse({
    ...validAddress,
    latitude: -10,
  });
  const longitudeOnly = citizenAddressSchema.safeParse({
    ...validAddress,
    longitude: -48,
  });
  const withoutCoordinates = citizenAddressSchema.safeParse(validAddress);

  assert.equal(latitudeOnly.success, false);
  assert.equal(longitudeOnly.success, false);
  assert.equal(withoutCoordinates.success, true);

  if (!latitudeOnly.success) {
    assert.equal(latitudeOnly.error.issues[0]?.path[0], "longitude");
  }

  if (!longitudeOnly.success) {
    assert.equal(longitudeOnly.error.issues[0]?.path[0], "latitude");
  }
});
