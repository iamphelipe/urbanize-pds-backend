import { CitizenAddress } from "@prisma/client";
import { prisma } from "../lib/prisma";

interface CitizenAddressData {
  label?: string;
  street: string;
  number?: string;
  noNumber: boolean;
  complement?: string;
  noComplement: boolean;
  district: string;
  city: string;
  state: string;
  zipCode?: string;
  latitude?: number;
  longitude?: number;
}

function formatAddress(address: CitizenAddress | null) {
  if (!address) {
    return null;
  }

  return {
    ...address,
    latitude: address.latitude ? Number(address.latitude) : null,
    longitude: address.longitude ? Number(address.longitude) : null,
  };
}

async function getCitizenAddress(userId: string) {
  const address = await prisma.citizenAddress.findUnique({
    where: {
      userId,
    },
  });

  return formatAddress(address);
}

async function createCitizenAddress(userId: string, data: CitizenAddressData) {
  const addressAlreadyExists = await prisma.citizenAddress.findUnique({
    where: {
      userId,
    },
  });

  if (addressAlreadyExists) {
    throw new Error("Endereço já cadastrado para este cidadão");
  }

  const address = await prisma.citizenAddress.create({
    data: {
      userId,
      label: data.label,
      street: data.street,
      number: data.noNumber ? null : data.number,
      noNumber: data.noNumber,
      complement: data.noComplement ? null : data.complement,
      noComplement: data.noComplement,
      district: data.district,
      city: data.city,
      state: data.state,
      zipCode: data.zipCode,
      latitude: data.latitude,
      longitude: data.longitude,
    },
  });

  return formatAddress(address);
}

async function updateCitizenAddress(userId: string, data: CitizenAddressData) {
  const address = await prisma.citizenAddress.findUnique({
    where: {
      userId,
    },
  });

  if (!address) {
    throw new Error("Endereço do cidadão não encontrado");
  }

  const updatedAddress = await prisma.citizenAddress.update({
    where: {
      userId,
    },
    data: {
      label: data.label,
      street: data.street,
      number: data.noNumber ? null : data.number,
      noNumber: data.noNumber,
      complement: data.noComplement ? null : data.complement,
      noComplement: data.noComplement,
      district: data.district,
      city: data.city,
      state: data.state,
      zipCode: data.zipCode,
      latitude: data.latitude,
      longitude: data.longitude,
    },
  });

  return formatAddress(updatedAddress);
}

export {
  getCitizenAddress,
  createCitizenAddress,
  updateCitizenAddress,
};